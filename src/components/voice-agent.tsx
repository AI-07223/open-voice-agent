"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { readChatStream } from "@/lib/chat";
import { isMicRunning, startMic, stopMic, utteranceToWavBlob } from "@/lib/audio";
import { isLikelyEcho, normalizeText, pickBestVoice, splitSentences, wordCount } from "@/lib/text";
import type { ConversationMeta } from "@/lib/memory";
import type { ChatMessage, Conversation } from "@/lib/types";
import { SettingsModal } from "./settings-modal";

type AgentStatus = "idle" | "listening" | "thinking" | "speaking" | "error" | "unsupported";

type Health = {
  ok: boolean;
  provider?: string;
  baseUrl?: string;
  model?: string;
  modelCount?: number;
  error?: string;
};

type VoiceConfig = {
  sttProvider: string;
  ttsProvider: string;
};

type SpeechRecognitionResultLike = {
  0: { transcript: string };
  isFinal: boolean;
};

type SpeechRecognitionEventLike = {
  results: ArrayLike<SpeechRecognitionResultLike>;
  resultIndex: number;
};

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  }
}

const STORAGE_KEY = "voice-agent.conversationId";
const QUICK_PROMPTS = [
  "Remember that I prefer short answers.",
  "What do you already know about me?",
  "Help me plan my next hour.",
];

function getRecognitionCtor() {
  if (typeof window === "undefined") return null;
  return window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
}

function Avatar({ status, mouthOpen }: { status: AgentStatus; mouthOpen: boolean }) {
  const eyeShape =
    status === "listening" ? "wide" : status === "thinking" ? "squint" : status === "speaking" ? "happy" : "normal";

  return (
    <div className="avatar-wrap" data-status={status}>
      <div className="ring ring-1" />
      <div className="ring ring-2" />
      <div className="ring ring-3" />
      <div className="particles">
        {Array.from({ length: 8 }).map((_, i) => (
          <span key={i} className="particle" style={{ "--i": i } as React.CSSProperties} />
        ))}
      </div>
      <svg className="avatar-svg" viewBox="0 0 200 200" fill="none" aria-hidden="true">
        <defs>
          <radialGradient id="coreGrad" cx="50%" cy="38%" r="62%">
            <stop offset="0%" stopColor="#fff6da" />
            <stop offset="35%" stopColor="#f2d7a1" />
            <stop offset="72%" stopColor="#d18942" />
            <stop offset="100%" stopColor="#5c3a18" />
          </radialGradient>
          <radialGradient id="glowGrad" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="rgba(242,215,161,0.5)" />
            <stop offset="100%" stopColor="rgba(242,215,161,0)" />
          </radialGradient>
        </defs>
        <circle cx="100" cy="100" r="92" fill="url(#glowGrad)" />
        <circle cx="100" cy="100" r="68" fill="url(#coreGrad)" className="orb" />
        <ellipse cx="78" cy="72" rx="24" ry="16" fill="rgba(255,255,255,0.28)" className="highlight" />
        <g className={`eyes eyes-${eyeShape}`}>
          <ellipse className="eye left-eye" cx="80" cy="92" rx="7" ry="9" fill="#1a1510" />
          <ellipse className="eye right-eye" cx="120" cy="92" rx="7" ry="9" fill="#1a1510" />
        </g>
        <ellipse className={`mouth ${mouthOpen ? "open" : ""}`} cx="100" cy="124" rx="16" ry={mouthOpen ? 10 : 3} fill="rgba(26,21,16,0.85)" />
      </svg>
      <div className="wave-bars">
        {Array.from({ length: 7 }).map((_, i) => (
          <span key={i} style={{ "--i": i } as React.CSSProperties} />
        ))}
      </div>
    </div>
  );
}

export function VoiceAgent() {
  const [turns, setTurns] = useState<ChatMessage[]>([]);
  const [status, setStatus] = useState<AgentStatus>("idle");
  const [draft, setDraft] = useState("");
  const [interimTranscript, setInterimTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [selectedVoiceURI, setSelectedVoiceURI] = useState("");
  const [handsFree, setHandsFree] = useState(true);
  const [muted, setMuted] = useState(false);
  const [mouthOpen, setMouthOpen] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [agentName, setAgentName] = useState("Atlas");
  const [summary, setSummary] = useState("");
  const [facts, setFacts] = useState<string[]>([]);
  const [streamingText, setStreamingText] = useState("");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [health, setHealth] = useState<Health | null>(null);
  const [voiceConfig, setVoiceConfig] = useState<VoiceConfig | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<ConversationMeta[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const statusRef = useRef<AgentStatus>("idle");
  const submitLockRef = useRef(false);
  const manualStopRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const spokenRef = useRef("");
  const speakQueueRef = useRef<string[]>([]);
  const speakingRef = useRef(false);
  const lipSyncTimerRef = useRef<number | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  const backoffRef = useRef(0);
  const conversationIdRef = useRef<string | null>(null);
  const voiceConfigRef = useRef<VoiceConfig | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const currentSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const speakEpochRef = useRef(0);
  const ttsPrefetchRef = useRef<Map<string, ArrayBuffer>>(new Map());

  const selectedVoice = useMemo(
    () => voices.find((voice) => voice.voiceURI === selectedVoiceURI) ?? pickBestVoice(voices),
    [selectedVoiceURI, voices],
  );

  useEffect(() => {
    statusRef.current = status;
  }, [status]);
  useEffect(() => {
    conversationIdRef.current = conversationId;
  }, [conversationId]);

  useEffect(() => {
    if (!("speechSynthesis" in window)) return;
    const refresh = () => setVoices(window.speechSynthesis.getVoices());
    refresh();
    window.speechSynthesis.onvoiceschanged = refresh;
    return () => {
      window.speechSynthesis.onvoiceschanged = null;
    };
  }, []);

  useEffect(() => {
    if (!selectedVoiceURI && voices.length > 0) {
      const preferred = pickBestVoice(voices);
      // Voices arrive asynchronously via onvoiceschanged; seeding the pick is intentional.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (preferred) setSelectedVoiceURI(preferred.voiceURI);
    }
  }, [selectedVoiceURI, voices]);

  // Persist preferences across reloads. The initial load is a one-time sync from
  // localStorage into state, deliberately done in an effect (not a lazy initializer)
  // so the server-rendered markup stays in sync during hydration.
  useEffect(() => {
    const handsFreeStored = window.localStorage.getItem("voice-agent.handsFree");
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (handsFreeStored === "0") setHandsFree(false);
    if (handsFreeStored === "1") setHandsFree(true);
    const mutedStored = window.localStorage.getItem("voice-agent.muted");
    if (mutedStored === "0") setMuted(false);
    if (mutedStored === "1") setMuted(true);
  }, []);
  useEffect(() => {
    const stored = window.localStorage.getItem("voice-agent.voiceUri");
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (stored && voices.some((voice) => voice.voiceURI === stored)) setSelectedVoiceURI(stored);
  }, [voices]);
  useEffect(() => {
    window.localStorage.setItem("voice-agent.handsFree", handsFree ? "1" : "0");
  }, [handsFree]);
  useEffect(() => {
    window.localStorage.setItem("voice-agent.muted", muted ? "1" : "0");
  }, [muted]);
  useEffect(() => {
    if (selectedVoiceURI) window.localStorage.setItem("voice-agent.voiceUri", selectedVoiceURI);
  }, [selectedVoiceURI]);

  useEffect(() => {
    let cancelled = false;
    const stored = window.localStorage.getItem(STORAGE_KEY);
    const loadOrCreate = () => {
      const query = stored ? `?id=${encodeURIComponent(stored)}` : "";
      void fetch(`/api/conversations${query}`)
        .then(async (response) => {
          if (response.status === 404) {
            window.localStorage.removeItem(STORAGE_KEY);
            return createFreshConversation();
          }
          if (!response.ok) return;
          const conversation = (await response.json()) as Conversation;
          if (cancelled) return;
          setConversationId(conversation.id);
          setTurns(conversation.messages);
          setSummary(conversation.summary);
          setFacts(conversation.facts);
          window.localStorage.setItem(STORAGE_KEY, conversation.id);
        })
        .catch(() => undefined);
    };
    const createFreshConversation = () => {
      void fetch("/api/conversations", { method: "POST" })
        .then(async (response) => {
          if (!response.ok || cancelled) return;
          const conversation = (await response.json()) as Conversation;
          setConversationId(conversation.id);
          window.localStorage.setItem(STORAGE_KEY, conversation.id);
        })
        .catch(() => undefined);
    };
    loadOrCreate();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    void fetch("/api/health")
      .then(async (response) => {
        const payload = (await response.json().catch(() => ({}))) as Health;
        setHealth({ ...payload, ok: response.ok && payload.ok });
      })
      .catch(() => setHealth({ ok: false, error: "Health check failed." }));
  }, []);

  // Learn which STT/TTS engines the server is configured for (settings-driven).
  useEffect(() => {
    const load = () => {
      void fetch("/api/settings")
        .then(async (response) => {
          if (!response.ok) return;
          const config = (await response.json()) as {
            stt: { provider: string };
            tts: { provider: string };
          };
          const next: VoiceConfig = { sttProvider: config.stt.provider, ttsProvider: config.tts.provider };
          voiceConfigRef.current = next;
          setVoiceConfig(next);
        })
        .catch(() => undefined);
    };
    load();
    return () => {
      voiceConfigRef.current = null;
    };
  }, []);

  useEffect(() => {
    return () => {
      recognitionRef.current?.abort();
      abortRef.current?.abort();
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      void stopMic();
      audioCtxRef.current?.close().catch(() => undefined);
    };
  }, []);

  const clearListeningRestart = useCallback(() => {
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, []);

  const startLipSync = useCallback(() => {
    if (lipSyncTimerRef.current !== null) return;
    lipSyncTimerRef.current = window.setInterval(() => {
      setMouthOpen((prev) => !prev && Math.random() > 0.25);
    }, 90);
  }, []);

  const stopLipSync = useCallback(() => {
    if (lipSyncTimerRef.current !== null) {
      window.clearInterval(lipSyncTimerRef.current);
      lipSyncTimerRef.current = null;
    }
    setMouthOpen(false);
  }, []);

  const interruptSpeech = useCallback(() => {
    speakEpochRef.current += 1;
    speakQueueRef.current = [];
    speakingRef.current = false;
    spokenRef.current = "";
    currentSourceRef.current?.stop();
    currentSourceRef.current = null;
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    stopLipSync();
    abortRef.current?.abort();
    abortRef.current = null;
  }, [stopLipSync]);

  /** Prefetch audio for a sentence so the next one starts with zero gap. */
  const prefetchTtsAudio = useCallback(async (text: string) => {
    if (voiceConfigRef.current?.ttsProvider === "browser") return;
    if (ttsPrefetchRef.current.has(text)) return;
    if (ttsPrefetchRef.current.size >= 12) ttsPrefetchRef.current.clear();
    try {
      const response = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) return;
      const buffer = await response.arrayBuffer();
      if (ttsPrefetchRef.current.size >= 12) ttsPrefetchRef.current.clear();
      ttsPrefetchRef.current.set(text, buffer);
    } catch {
      // prefetch is best-effort; the speaker will fetch on demand
    }
  }, []);

  /** Play one sentence through the server-side TTS engine (/api/tts → AudioContext). */
  const speakSentenceServer = useCallback(
    async (text: string) => {
      const epoch = speakEpochRef.current;
      let arrayBuffer = ttsPrefetchRef.current.get(text);
      if (arrayBuffer) {
        ttsPrefetchRef.current.delete(text);
      } else {
        const response = await fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
        });
        if (!response.ok) {
          const payload = (await response.json().catch(() => ({}))) as { error?: string };
          throw new Error(payload.error ?? "Speech synthesis failed.");
        }
        if (speakEpochRef.current !== epoch) return; // interrupted while fetching
        arrayBuffer = await response.arrayBuffer();
        if (speakEpochRef.current !== epoch) return;
      }
      const ctx = audioCtxRef.current ?? new AudioContext();
      audioCtxRef.current = ctx;
      if (ctx.state === "suspended") await ctx.resume();
      const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
      if (speakEpochRef.current !== epoch) return;
      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);
      currentSourceRef.current = source;
      await new Promise<void>((resolve) => {
        source.onended = () => resolve();
        source.start();
      });
      if (currentSourceRef.current === source) currentSourceRef.current = null;
    },
    [],
  );

  /** Fallback: speak one sentence via the browser's speechSynthesis. */
  const speakSentenceBrowser = useCallback(
    (text: string) => {
      return new Promise<void>((resolve) => {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.rate = 0.98;
        utterance.pitch = 1.02;
        utterance.lang = selectedVoice?.lang || "en-US";
        if (selectedVoice) utterance.voice = selectedVoice;
        utterance.onend = () => resolve();
        utterance.onerror = () => resolve();
        window.speechSynthesis.resume();
        window.speechSynthesis.speak(utterance);
      });
    },
    [selectedVoice],
  );

  const speakNext = useCallback(async () => {
    if (muted || speakingRef.current) return;
    const next = speakQueueRef.current.shift();
    if (!next) {
      setStatus("idle");
      stopLipSync();
      return;
    }

    spokenRef.current = `${spokenRef.current} ${next}`.trim();
    speakingRef.current = true;
    setStatus("speaking");
    startLipSync();

    const serverTts = voiceConfigRef.current?.ttsProvider !== "browser";
    try {
      if (serverTts) await speakSentenceServer(next);
      else await speakSentenceBrowser(next);
    } catch {
      // Server TTS failed (model not downloaded yet, engine busy): fall back to the browser voice.
      try {
        await speakSentenceBrowser(next);
      } catch {
        // Nothing left to try — drop this sentence and move on.
      }
    } finally {
      speakingRef.current = false;
      void speakNext();
    }
  }, [muted, speakSentenceBrowser, speakSentenceServer, startLipSync, stopLipSync]);

  const enqueueSpeech = useCallback(
    (text: string) => {
      if (muted) return;
      const clean = normalizeText(text);
      if (!clean) return;
      speakQueueRef.current.push(clean);
      // Fetch this sentence's audio immediately (parallel with playback of the
      // previous sentence) so there is no gap between spoken sentences.
      void prefetchTtsAudio(clean);
      speakNext();
    },
    [muted, prefetchTtsAudio, speakNext],
  );

  const scheduleListeningRestart = useCallback(() => {
    if (!handsFree || manualStopRef.current) return;
    if (voiceConfigRef.current?.sttProvider !== "none") return; // VAD mic keeps running
    clearListeningRestart();
    const delay = backoffRef.current === 0 ? 250 : backoffRef.current;
    backoffRef.current = backoffRef.current === 0 ? 250 : Math.min(backoffRef.current * 2, 3000);
    restartTimerRef.current = window.setTimeout(() => {
      restartTimerRef.current = null;
      if (!manualStopRef.current && !submitLockRef.current) startListening();
    }, delay);
  },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [handsFree, clearListeningRestart],
  );

  const submitUtterance = useCallback(
    async (rawText: string) => {
      const text = normalizeText(rawText);
      if (!text || submitLockRef.current) return;

      submitLockRef.current = true;
      interruptSpeech();
      setError(null);
      setInterimTranscript("");
      setStreamingText("");
      setStatus("thinking");

      const userTurn: ChatMessage = {
        id: crypto.randomUUID(),
        role: "user",
        content: text,
        ts: Date.now(),
      };
      setTurns((current) => [...current, userTurn]);

      const controller = new AbortController();
      abortRef.current = controller;
      let sentenceBuffer = "";
      let fullReply = "";

      try {
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            conversationId: conversationIdRef.current,
            message: text,
          }),
        });

        if (!response.ok) {
          const payload = (await response.json().catch(() => ({}))) as { error?: string };
          throw new Error(payload.error ?? "LM Studio is unavailable.");
        }

        for await (const event of readChatStream(response)) {
          if (event.type === "meta") {
            setConversationId(event.conversationId);
            setAgentName(event.agentName);
            if (event.model) setHealth((current) => ({ ...current, ok: true, model: event.model }));
            window.localStorage.setItem(STORAGE_KEY, event.conversationId);
          } else if (event.type === "delta") {
            fullReply += event.text;
            sentenceBuffer += event.text;
            setStreamingText(fullReply);
            const { ready, rest } = splitSentences(sentenceBuffer);
            if (ready.length > 0) {
              sentenceBuffer = rest;
              enqueueSpeech(ready.join(" "));
            }
          } else if (event.type === "done") {
            fullReply = event.reply;
            setConversationId(event.conversationId);
            setSummary(event.summary);
            setFacts(event.facts);
            window.localStorage.setItem(STORAGE_KEY, event.conversationId);
          } else if (event.type === "error") {
            throw new Error(event.error);
          }
        }

        if (sentenceBuffer.trim()) enqueueSpeech(sentenceBuffer);
        const reply = normalizeText(fullReply);
        if (reply) {
          setTurns((current) => [
            ...current,
            { id: crypto.randomUUID(), role: "assistant", content: reply, ts: Date.now() },
          ]);
        }
        setStreamingText("");
        if (muted) setStatus("idle");
      } catch (cause) {
        if ((cause as { name?: string }).name === "AbortError") {
          setStatus("idle");
        } else {
          const message = cause instanceof Error ? cause.message : "LM Studio is unavailable.";
          setError(message);
          setStatus("error");
        }
        setStreamingText("");
      } finally {
        submitLockRef.current = false;
        abortRef.current = null;
        if (handsFree && !manualStopRef.current) scheduleListeningRestart();
      }
    },
    [enqueueSpeech, handsFree, interruptSpeech, muted, scheduleListeningRestart],
  );
  function startListening() {
    manualStopRef.current = false;
    clearListeningRestart();
    setError(null);
    if (voiceConfigRef.current?.sttProvider !== "none") {
      void startLocalListening();
    } else {
      startLegacyListening();
    }
  }

  /** Local pipeline: Silero VAD gates utterances, /api/stt transcribes them. */
  async function startLocalListening() {
    try {
      await startMic({
        onSpeechStart: () => undefined,
        onUtterance: (audio) => void handleUtterance(audio),
      });
      if (statusRef.current !== "thinking" && statusRef.current !== "speaking") {
        setStatus("listening");
      }
    } catch (cause) {
      manualStopRef.current = true;
      const message = cause instanceof Error ? cause.message : "Microphone access failed.";
      setError(`Could not start the microphone: ${message}`);
      setStatus("error");
    }
  }

  async function handleUtterance(audio: Float32Array) {
    if (submitLockRef.current || manualStopRef.current) return;
    try {
      const response = await fetch("/api/stt", {
        method: "POST",
        headers: { "Content-Type": "audio/wav" },
        body: utteranceToWavBlob(audio),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error ?? "Transcription failed.");
      }
      const payload = (await response.json()) as { text?: string };
      const heard = normalizeText(payload.text ?? "");
      if (!heard) return;
      const speaking = statusRef.current === "speaking" || speakingRef.current;
      if (speaking && isLikelyEcho(heard, spokenRef.current)) return;
      setInterimTranscript(heard);
      void submitUtterance(heard);
    } catch (cause) {
      if (submitLockRef.current || manualStopRef.current) return;
      setError(cause instanceof Error ? cause.message : "Transcription failed.");
      setStatus("error");
    }
  }

  /** Legacy pipeline: browser Web Speech API (used when STT is set to disabled/none). */
  function startLegacyListening() {
    const Recognition = getRecognitionCtor();
    if (!Recognition) {
      setStatus("unsupported");
      setError("This browser does not support speech recognition. You can still type.");
      return;
    }

    if (recognitionRef.current) return;

    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = selectedVoice?.lang || "en-US";

    recognition.onstart = () => {
      backoffRef.current = 0;
      if (statusRef.current !== "thinking" && statusRef.current !== "speaking") {
        setStatus("listening");
      }
    };

    recognition.onresult = (event) => {
      let finalText = "";
      let interimText = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const transcript = normalizeText(result[0]?.transcript ?? "");
        if (result.isFinal) finalText += `${transcript} `;
        else interimText += `${transcript} `;
      }

      const heard = normalizeText(finalText || interimText);
      setInterimTranscript(normalizeText(interimText));

      const speaking = statusRef.current === "speaking" || speakingRef.current;
      if (speaking && heard && !isLikelyEcho(heard, spokenRef.current)) {
        if (wordCount(heard) >= 2) interruptSpeech();
      }

      if (normalizeText(finalText) && !isLikelyEcho(finalText, spokenRef.current)) {
        void submitUtterance(finalText);
      }
    };

    recognition.onerror = (event) => {
      if (event.error === "aborted" || event.error === "no-speech") return;
      if (event.error === "not-allowed") {
        manualStopRef.current = true;
        setHandsFree(false);
        setError("Microphone access denied.");
        setStatus("error");
      }
    };

    recognition.onend = () => {
      recognitionRef.current = null;
      if (manualStopRef.current) return;
      if (handsFree) scheduleListeningRestart();
    };

    recognitionRef.current = recognition;
    recognition.start();
  }

  function stopListening() {
    manualStopRef.current = true;
    backoffRef.current = 0;
    clearListeningRestart();
    if (voiceConfigRef.current?.sttProvider !== "none") {
      void stopMic();
    } else {
      recognitionRef.current?.stop();
      recognitionRef.current = null;
    }
    setStatus("idle");
  }

  async function startNewConversation() {
    interruptSpeech();
    window.localStorage.removeItem(STORAGE_KEY);
    const response = await fetch("/api/conversations", { method: "POST" });
    const conversation = (await response.json()) as Conversation;
    setConversationId(conversation.id);
    setTurns([]);
    setSummary("");
    setFacts([]);
    setError(null);
    window.localStorage.setItem(STORAGE_KEY, conversation.id);
    setStatus("idle");
  }

  async function openHistory() {
    if (historyOpen) {
      setHistoryOpen(false);
      return;
    }
    setHistoryOpen(true);
    setHistoryLoading(true);
    try {
      const response = await fetch("/api/conversations");
      if (response.ok) setHistory((await response.json()) as ConversationMeta[]);
    } catch {
      // keep the panel empty on failure
    } finally {
      setHistoryLoading(false);
    }
  }

  async function resumeConversation(id: string) {
    try {
      const response = await fetch(`/api/conversations?id=${encodeURIComponent(id)}`);
      if (!response.ok) return;
      const conversation = (await response.json()) as Conversation;
      interruptSpeech();
      setConversationId(conversation.id);
      setTurns(conversation.messages);
      setSummary(conversation.summary);
      setFacts(conversation.facts);
      window.localStorage.setItem(STORAGE_KEY, conversation.id);
      setHistoryOpen(false);
      setStatus("idle");
    } catch {
      // ignore resume failures
    }
  }

  async function renameConversation(id: string, currentTitle: string) {
    const title = window.prompt("New title:", currentTitle);
    if (!title?.trim()) return;
    const response = await fetch(`/api/conversations/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    });
    if (response.ok) void openHistory();
  }

  async function deleteConversation(id: string) {
    if (!window.confirm("Delete this conversation and everything it remembers?")) return;
    const response = await fetch(`/api/conversations/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!response.ok) return;
    if (id === conversationId) {
      void startNewConversation();
    } else {
      void openHistory();
    }
  }

  async function forgetFact(fact: string) {
    if (!conversationId) return;
    const next = facts.filter((item) => item !== fact);
    const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ facts: next }),
    });
    if (response.ok) setFacts(next);
  }

  const statusLabel =
    status === "unsupported"
      ? "Voice unavailable"
      : status === "listening"
        ? "Listening"
        : status === "thinking"
          ? "Thinking"
          : status === "speaking"
            ? "Speaking — interrupt anytime"
            : status === "error"
              ? "Error"
              : "Ready";

  const statusColor =
    status === "listening"
      ? "var(--success)"
      : status === "thinking"
        ? "var(--accent-strong)"
        : status === "speaking"
          ? "var(--accent)"
          : status === "error"
            ? "var(--danger)"
            : "var(--text-soft)";

  return (
    <main className="page-shell">
      <section className="voice-shell">
        <header className="voice-header">
          <div>
            <p className="eyebrow">Local voice agent</p>
            <h1 className="headline">Talk to {agentName}.</h1>
            <p className="lede">
              Runs on LM Studio on this machine. Interrupt mid-sentence, and it remembers the conversation as
              meaning — not a pile of leftover words.
            </p>
          </div>
          <span className="status-pill" style={{ "--status-color": statusColor } as React.CSSProperties}>
            <span className="status-dot" />
            {statusLabel}
          </span>
          {health && (
            <p className="model-line">
              {health.ok ? (
                <>
                  <span className="model-ok">● online</span> · {health.provider} · {health.model ?? "auto"}
                </>
              ) : (
                <>
                  <span className="model-bad">● offline</span> · {health.error ?? "model provider unreachable"}
                </>
              )}
            </p>
          )}
        </header>

        <div className="voice-layout">
          <section className="avatar-section">
            <Avatar status={status} mouthOpen={mouthOpen} />
            <div className="controls-row">
              <button
                className={`btn btn-primary ${status === "listening" ? "active" : ""}`}
                type="button"
                onClick={status === "listening" ? stopListening : startListening}
              >
                {status === "listening" ? "■ Stop" : "🎤 Talk"}
              </button>
              <button className={`btn ${handsFree ? "btn-active" : "btn-ghost"}`} type="button" onClick={() => setHandsFree((value) => !value)}>
                {handsFree ? "Hands-free on" : "Hands-free off"}
              </button>
              <button className={`btn ${muted ? "btn-ghost" : "btn-active"}`} type="button" onClick={() => setMuted((value) => !value)}>
                {muted ? "Muted" : "Sound on"}
              </button>
              {(status === "speaking" || status === "thinking") && (
                <button
                  className="btn btn-danger"
                  type="button"
                  onClick={() => {
                    interruptSpeech();
                    setStatus("idle");
                  }}
                >
                  Interrupt
                </button>
              )}
            </div>
            <div className="live-caption">
              {interimTranscript ? (
                <p>
                  <span className="caption-prefix">You: </span>
                  {interimTranscript}
                </p>
              ) : (
                <p className="caption-hint">
                  {status === "speaking" ? "Speak to interrupt" : "Press Talk, or just start speaking in hands-free mode"}
                </p>
              )}
            </div>
            {voiceConfig?.ttsProvider === "browser" && voices.length > 1 && (
              <div className="voice-picker">
                <label htmlFor="voice-select">Voice</label>
                <select id="voice-select" value={selectedVoiceURI} onChange={(event) => setSelectedVoiceURI(event.target.value)}>
                  {voices
                    .filter((voice) => /^en/i.test(voice.lang))
                    .map((voice) => (
                      <option key={voice.voiceURI} value={voice.voiceURI}>
                        {voice.name}
                      </option>
                    ))}
                </select>
              </div>
            )}
            {voiceConfig?.ttsProvider !== "browser" && (
              <p className="caption-hint">Voice managed in Settings → Text-to-speech</p>
            )}
          </section>

          <section className="chat-section">
            <div className="chat-header">
              <h2>Conversation</h2>
              <div className="header-actions">
                <button className="btn btn-ghost btn-sm" type="button" onClick={() => void openHistory()}>
                  🗂 History
                </button>
                <button className="btn btn-ghost btn-sm" type="button" onClick={() => setSettingsOpen(true)}>
                  ⚙ Settings
                </button>
                <button className="btn btn-ghost btn-sm" type="button" onClick={() => void startNewConversation()}>
                  New chat
                </button>
              </div>
            </div>
            {historyOpen && (
              <div className="history-panel" role="listbox" aria-label="Past conversations">
                <div className="history-head">
                  <strong>Past conversations</strong>
                  <button type="button" className="history-close" onClick={() => setHistoryOpen(false)} aria-label="Close history">
                    ✕
                  </button>
                </div>
                {historyLoading ? (
                  <p className="history-empty">Loading…</p>
                ) : history.length === 0 ? (
                  <p className="history-empty">No past conversations yet.</p>
                ) : (
                  history.map((item) => (
                    <div
                      key={item.id}
                      className={`history-item ${item.id === conversationId ? "history-current" : ""}`}
                      role="option"
                      onClick={() => void resumeConversation(item.id)}
                    >
                      <div className="history-item-main">
                        <span className="history-title">{item.title || "Untitled"}</span>
                        <span className="history-meta">
                          {new Date(item.updatedAt).toLocaleString()} · {item.messageCount}{" "}
                          {item.messageCount === 1 ? "message" : "messages"}
                        </span>
                      </div>
                      <div className="history-item-actions">
                        <button
                          type="button"
                          className="history-action"
                          title="Rename"
                          onClick={(event) => {
                            event.stopPropagation();
                            void renameConversation(item.id, item.title);
                          }}
                        >
                          ✎
                        </button>
                        <button
                          type="button"
                          className="history-action history-delete"
                          title="Delete"
                          onClick={(event) => {
                            event.stopPropagation();
                            void deleteConversation(item.id);
                          }}
                        >
                          🗑
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
            {(summary || facts.length > 0) && (
              <div className="memory-card">
                <strong>Memory</strong>
                {summary ? <div className="memory-summary">{summary}</div> : null}
                {facts.length > 0 && (
                  <ul className="fact-list">
                    {facts.slice(0, 6).map((fact) => (
                      <li key={fact} className="fact-item">
                        <span>{fact}</span>
                        <button
                          type="button"
                          className="fact-remove"
                          title="Forget this"
                          aria-label={`Forget: ${fact}`}
                          onClick={() => void forgetFact(fact)}
                        >
                          ✕
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <div className="turn-list" aria-live="polite">
              {turns.map((turn) => (
                <div key={turn.id} className={`turn turn-${turn.role}`}>
                  <div className="turn-avatar">{turn.role === "assistant" ? "A" : "U"}</div>
                  <div className="turn-body">
                    <span className="turn-name">{turn.role === "user" ? "You" : agentName}</span>
                    <p>{turn.content}</p>
                  </div>
                </div>
              ))}
              {(status === "thinking" || streamingText) && (
                <div className="turn turn-assistant">
                  <div className="turn-avatar">A</div>
                  <div className="turn-body">
                    <span className="turn-name">{agentName}</span>
                    {streamingText ? <p>{streamingText}</p> : <div className="typing-dots"><span /><span /><span /></div>}
                  </div>
                </div>
              )}
            </div>
            <form
              className="text-input-row"
              onSubmit={(event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                const next = draft;
                setDraft("");
                void submitUtterance(next);
              }}
            >
              <input className="text-input" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Type a message..." />
              <button className="btn btn-primary" type="submit" disabled={!draft.trim()}>
                Send
              </button>
            </form>
            <div className="quick-prompts">
              {QUICK_PROMPTS.map((prompt) => (
                <button key={prompt} className="chip" type="button" onClick={() => void submitUtterance(prompt)}>
                  {prompt}
                </button>
              ))}
            </div>
            {error && <div className="error-banner">{error}</div>}
          </section>
        </div>
      </section>
      {settingsOpen && (
        <SettingsModal
          onClose={() => setSettingsOpen(false)}
          onSaved={() => {
            void fetch("/api/health")
              .then(async (response) => {
                const payload = (await response.json().catch(() => ({}))) as Health;
                setHealth({ ...payload, ok: response.ok && payload.ok });
              })
              .catch(() => setHealth({ ok: false, error: "Health check failed." }));
            void fetch("/api/settings")
              .then(async (response) => {
                if (!response.ok) return;
                const config = (await response.json()) as { stt: { provider: string }; tts: { provider: string } };
                const next: VoiceConfig = { sttProvider: config.stt.provider, ttsProvider: config.tts.provider };
                voiceConfigRef.current = next;
                setVoiceConfig(next);
                // Re-arm the mic so a changed STT engine applies immediately.
                if (isMicRunning() && next.sttProvider === "none") {
                  await stopMic();
                } else if (!isMicRunning() && next.sttProvider !== "none" && handsFree) {
                  startListening();
                }
              })
              .catch(() => undefined);
          }}
        />
      )}
    </main>
  );
}
