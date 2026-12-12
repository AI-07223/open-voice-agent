"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import type { SanitizedConfig } from "@/lib/config";

type CapabilityForm = {
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  hasKey: boolean;
};

type TtsForm = CapabilityForm & { voice: string };

type SettingsForm = {
  agentName: string;
  llm: CapabilityForm;
  embed: CapabilityForm;
  stt: CapabilityForm;
  tts: TtsForm;
};

type SettingsPayload = {
  agentName?: string;
  llm?: Partial<CapabilityForm> & { apiKey?: string };
  embed?: Partial<CapabilityForm> & { apiKey?: string };
  stt?: Partial<CapabilityForm> & { apiKey?: string };
  tts?: Partial<TtsForm> & { apiKey?: string };
};

const LLM_PROVIDERS = [
  { value: "openai-compatible", label: "OpenAI-compatible (LM Studio, Ollama, vLLM, OpenAI, Groq, OpenRouter…)" },
  { value: "anthropic", label: "Anthropic (Claude)" },
  { value: "google", label: "Google (Gemini)" },
];

const CAP_PROVIDERS = [
  { value: "openai-compatible", label: "OpenAI-compatible" },
  { value: "none", label: "Disabled" },
];

const STT_PROVIDERS = [
  { value: "openai-compatible", label: "OpenAI-compatible (whisper)" },
  { value: "none", label: "Browser speech recognition (legacy)" },
];

const TTS_PROVIDERS = [
  { value: "kokoro", label: "Kokoro (local neural TTS)" },
  { value: "openai-compatible", label: "OpenAI-compatible /audio/speech" },
  { value: "browser", label: "Browser speechSynthesis" },
];

const TTS_VOICES = [
  "af_heart",
  "af_bella",
  "af_nicole",
  "af_sky",
  "am_michael",
  "am_fenrir",
  "am_puck",
  "bf_emma",
  "bm_george",
];

export function SettingsModal({ onClose, onSaved }: { onClose: () => void; onSaved?: () => void }) {
  const [form, setForm] = useState<SettingsForm | null>(null);
  const [models, setModels] = useState<Record<string, string[]>>({});
  const [loadingModels, setLoadingModels] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resolvedModel, setResolvedModel] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/settings")
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load settings.");
        const config = (await response.json()) as SanitizedConfig;
        if (cancelled) return;
        const cap = (c: { provider: string; baseUrl: string; model: string; hasKey: boolean }): CapabilityForm => ({
          provider: c.provider,
          baseUrl: c.baseUrl,
          apiKey: "",
          model: c.model,
          hasKey: c.hasKey,
        });
        setForm({
          agentName: config.agentName,
          llm: cap(config.llm),
          embed: cap(config.embed),
          stt: cap(config.stt),
          tts: { ...cap(config.tts), voice: config.tts.voice },
        });
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "Failed to load settings.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const setCap = useCallback(
    (key: "llm" | "embed" | "stt" | "tts", patch: Partial<CapabilityForm> & Partial<TtsForm>) => {
      setForm((current) => (current ? { ...current, [key]: { ...current[key], ...patch } } : current));
    },
    [],
  );

  const loadModels = useCallback(
    async (cap: "llm" | "embed" | "stt") => {
      const capability = form?.[cap];
      if (!capability || capability.provider === "none") return;
      setLoadingModels((current) => ({ ...current, [cap]: true }));
      setError(null);
      try {
        const response = await fetch(`/api/settings/models?cap=${cap}`);
        const payload = (await response.json()) as { ok: boolean; models?: string[]; error?: string };
        if (!payload.ok) throw new Error(payload.error ?? "Failed to list models.");
        setModels((current) => ({ ...current, [cap]: payload.models ?? [] }));
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Failed to list models.");
      } finally {
        setLoadingModels((current) => ({ ...current, [cap]: false }));
      }
    },
    [form],
  );

  // Auto-load: fetch model lists (and the currently resolved model) as soon as the modal opens.
  // The effect intentionally seeds UI state from async provider data — that is its only job.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!form) return;
    for (const cap of ["llm", "embed", "stt"] as const) {
      if (form[cap].provider !== "none") void loadModels(cap);
    }
    void fetch("/api/health")
      .then(async (response) => {
        if (!response.ok) return;
        const payload = (await response.json()) as { model?: string };
        if (payload.model) setResolvedModel(payload.model);
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form !== null]);
  /* eslint-enable react-hooks/set-state-in-effect */

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const payload: SettingsPayload = {
        agentName: form.agentName,
        llm: { ...form.llm },
        embed: { ...form.embed },
        stt: { ...form.stt },
        tts: { ...form.tts },
      };
      // Never send an untouched key back: an empty apiKey with hasKey means "keep".
      for (const key of ["llm", "embed", "stt", "tts"] as const) {
        const field = payload[key];
        if (field && field.apiKey === "" && (form[key] as CapabilityForm).hasKey) {
          delete field.apiKey;
        }
      }
      const response = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Failed to save settings.");
      }
      setSaved(true);
      onSaved?.();
      window.setTimeout(onClose, 900);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to save settings.");
    } finally {
      setSaving(false);
    }
  }

  function removeKey(cap: "llm" | "embed" | "stt" | "tts") {
    setCap(cap, { apiKey: "", hasKey: false });
  }

  if (!form) {
    return (
      <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Settings">
        <div className="settings-modal">Loading settings…</div>
      </div>
    );
  }

  const renderCapability = (
    key: "llm" | "embed" | "stt",
    title: string,
    hint: string,
    providers: Array<{ value: string; label: string }>,
  ) => {
    const cap = form[key];
    const isDisabled = cap.provider === "none";
    const modelList = models[key] ?? [];
    return (
      <section className="settings-section">
        <h3>{title}</h3>
        <p className="settings-hint">{hint}</p>
        <div className="settings-grid">
          <label className="settings-field">
            <span>Provider</span>
            <select value={cap.provider} onChange={(event) => setCap(key, { provider: event.target.value })}>
              {providers.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="settings-field">
            <span>Base URL</span>
            <input
              type="url"
              value={cap.baseUrl}
              disabled={isDisabled}
              placeholder="http://127.0.0.1:1234/v1"
              onChange={(event) => setCap(key, { baseUrl: event.target.value })}
            />
          </label>
          <label className="settings-field">
            <span>API key {cap.hasKey ? "(saved — leave empty to keep)" : ""}</span>
            <input
              type="password"
              value={cap.apiKey}
              disabled={isDisabled}
              placeholder={cap.hasKey ? "••••••••" : "Optional for local servers"}
              onChange={(event) => setCap(key, { apiKey: event.target.value })}
            />
            {cap.hasKey && (
              <button type="button" className="settings-link" onClick={() => removeKey(key)}>
                Remove key
              </button>
            )}
          </label>
          <label className="settings-field">
            <span>Model</span>
            <div className="settings-model-row">
              <select
                value={cap.model}
                disabled={isDisabled}
                onChange={(event) => setCap(key, { model: event.target.value })}
              >
                <option value="">
                  {loadingModels[key] ? "Loading models…" : "Auto — fastest available"}
                </option>
                {modelList.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={isDisabled || loadingModels[key]}
                onClick={() => void loadModels(key)}
              >
                Refresh
              </button>
            </div>
            {modelList.length === 0 && !loadingModels[key] && (
              <span className="settings-models">No models listed — check the base URL or press Refresh.</span>
            )}
            {modelList.length > 0 && (
              <span className="settings-models">{modelList.length} models available</span>
            )}
            {key === "llm" && cap.model === "" && resolvedModel && (
              <span className="settings-models">
                Currently running: <strong>{resolvedModel}</strong>
              </span>
            )}
          </label>
        </div>
      </section>
    );
  };

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Settings" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <form className="settings-modal" onSubmit={(event) => void handleSubmit(event)}>
        <header className="settings-header">
          <h2>Settings</h2>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            ✕
          </button>
        </header>

        <section className="settings-section">
          <h3>Agent</h3>
          <div className="settings-grid">
            <label className="settings-field">
              <span>Name</span>
              <input
                type="text"
                value={form.agentName}
                onChange={(event) => setForm({ ...form, agentName: event.target.value })}
              />
            </label>
          </div>
        </section>

        {renderCapability("llm", "Chat model", "The brain. Any provider: local or cloud.", LLM_PROVIDERS)}
        {renderCapability("embed", "Embeddings", "Powers cross-conversation memory search.", CAP_PROVIDERS)}
        {renderCapability("stt", "Speech-to-text", "Transcribes your voice. Local whisper or cloud.", STT_PROVIDERS)}

        <section className="settings-section">
          <h3>Text-to-speech</h3>
          <p className="settings-hint">How the agent speaks back. Kokoro runs fully local.</p>
          <div className="settings-grid">
            <label className="settings-field">
              <span>Provider</span>
              <select value={form.tts.provider} onChange={(event) => setCap("tts", { provider: event.target.value })}>
                {TTS_PROVIDERS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            {form.tts.provider === "kokoro" ? (
              <label className="settings-field">
                <span>Voice</span>
                <select value={form.tts.voice} onChange={(event) => setCap("tts", { voice: event.target.value })}>
                  {TTS_VOICES.map((voice) => (
                    <option key={voice} value={voice}>
                      {voice}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <>
                <label className="settings-field">
                  <span>Base URL</span>
                  <input
                    type="url"
                    value={form.tts.baseUrl}
                    onChange={(event) => setCap("tts", { baseUrl: event.target.value })}
                  />
                </label>
                <label className="settings-field">
                  <span>API key</span>
                  <input
                    type="password"
                    value={form.tts.apiKey}
                    placeholder={form.tts.hasKey ? "••••••••" : "Optional"}
                    onChange={(event) => setCap("tts", { apiKey: event.target.value })}
                  />
                  {form.tts.hasKey && (
                    <button type="button" className="settings-link" onClick={() => removeKey("tts")}>
                      Remove key
                    </button>
                  )}
                </label>
              </>
            )}
          </div>
        </section>

        {error && <div className="error-banner">{error}</div>}
        {saved && <div className="settings-saved">Saved — applies immediately.</div>}

        <footer className="settings-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? "Saving…" : "Save settings"}
          </button>
        </footer>
      </form>
    </div>
  );
}
