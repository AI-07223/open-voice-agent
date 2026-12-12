/** Pure text helpers shared by the voice agent UI. */

export function normalizeText(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

export function wordCount(text: string) {
  return normalizeText(text).split(" ").filter(Boolean).length;
}

export function isLikelyEcho(heard: string, spoken: string) {
  const a = normalizeText(heard).toLowerCase();
  const b = normalizeText(spoken).toLowerCase();
  if (!a || !b) return false;
  if (b.includes(a)) return true;
  const heardWords = a.split(" ");
  const spokenWords = new Set(b.split(" "));
  const overlap = heardWords.filter((word) => spokenWords.has(word)).length;
  return heardWords.length > 0 && overlap / heardWords.length >= 0.7;
}

export function pickBestVoice(voices: SpeechSynthesisVoice[]) {
  if (voices.length === 0) return null;
  const preferred = [/google us english/i, /samantha/i, /aria/i, /jenny/i, /zira/i, /ava/i];
  return (
    voices.find((voice) => preferred.some((pattern) => pattern.test(voice.name))) ??
    voices.find((voice) => /^en/i.test(voice.lang)) ??
    voices[0]
  );
}

/** Split text into spoken sentences at sentence boundaries; trailing fragment is kept for later. */
export function splitSentences(text: string): { ready: string[]; rest: string } {
  const parts = text.split(/(?<=[.!?])\s+/);
  if (parts.length <= 1) return { ready: [], rest: text };
  return { ready: parts.slice(0, -1), rest: parts.at(-1) ?? "" };
}
