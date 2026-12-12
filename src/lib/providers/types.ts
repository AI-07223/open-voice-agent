/**
 * Provider abstraction: every model-backed capability (chat LLM, embeddings,
 * speech-to-text, text-to-speech) is pluggable. Add a new backend family by
 * implementing these interfaces in one adapter file and registering it in
 * `src/lib/providers/index.ts`.
 */

export type ProviderRole = "system" | "user" | "assistant";

export type ProviderMessage = {
  role: ProviderRole;
  content: string;
};

export type ProviderStreamOptions = {
  maxTokens?: number;
};

export interface ChatProvider {
  readonly kind: "openai-compatible" | "anthropic" | "google";
  readonly baseUrl: string;
  /** Model that will be used: explicit config or auto-detected (cached briefly). */
  resolveModel(): Promise<string>;
  listModels(): Promise<string[]>;
  /** Streams text deltas. The upstream request is sent eagerly; failures throw before the first yield. */
  streamChat(messages: ProviderMessage[], opts?: ProviderStreamOptions): Promise<AsyncGenerator<string>>;
  completeChat(messages: ProviderMessage[], opts?: ProviderStreamOptions): Promise<string>;
}

export interface EmbeddingProvider {
  readonly kind: "openai-compatible";
  readonly baseUrl: string;
  resolveModel(): Promise<string>;
  listModels(): Promise<string[]>;
  embed(texts: string[]): Promise<number[][]>;
}

export interface SttProvider {
  readonly kind: "openai-compatible";
  readonly baseUrl: string;
  resolveModel(): Promise<string>;
  transcribe(audio: Blob, mimeType: string): Promise<string>;
}

export interface TtsProvider {
  readonly kind: "kokoro" | "openai-compatible" | "browser";
  synthesize(text: string): Promise<Uint8Array<ArrayBuffer>>;
}

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */

export type ModelKind = "chat" | "embed" | "stt";

const SLOW_MARKERS = /reasoning|lewdplay|uncensored|dark|opus|sonnet|r1/;
const FAST_MARKERS = /(^|[.\-_/])(tiny|nano|mini|small|flash|turbo|lite|1\.5b|0\.5b|3b|4b|8b)([.\-_/]|$)/;
const BIG_MARKERS = /(^|[.\-_/])(14b|20b|21b|23b|27b|32b|70b|74b)([.\-_/]|$)/;
const VISION_MARKERS = /4\.\dv|vision|multimodal|vl([.\-_/]|$)/;

function scoreChatModel(lower: string): number {
  if (/embed|whisper|rerank|tts|audio/.test(lower)) return -100;
  let score = 0;
  // Fast small models first: tiny/flash/8b beat anything bigger for time-to-first-token.
  if (FAST_MARKERS.test(lower)) score += 6;
  else if (/(^|[.\-_/])(9b|12b)([.\-_/]|$)/.test(lower)) score += 1;
  // MoE with small active params (e.g. -a3b) helps token speed but NOT model load/swap cost.
  if (/a\d+b/.test(lower)) score += 2;
  // Absolute size dominates load/swap latency on local servers — cap it hard.
  if (BIG_MARKERS.test(lower)) score -= 8;
  if (VISION_MARKERS.test(lower)) score -= 4; // vision models are wrong for plain voice chat
  if (SLOW_MARKERS.test(lower)) score -= 5;
  return score;
}

function scoreModel(id: string, kind: ModelKind): number {
  const lower = id.toLowerCase();
  if (kind === "embed") {
    return lower.includes("embed") ? 4 : -3;
  }
  if (kind === "stt") {
    let score = 0;
    if (lower.includes("whisper")) score += 4;
    if (lower.includes("transcrib")) score += 3;
    if (/(^|[.\-_/])(tiny|base|small)([.\-_/]|$)/.test(lower)) score += 2;
    if (lower.includes("turbo")) score += 1; // fast variant
    if (lower.includes("large") || lower.includes("medium")) score -= 2;
    return score;
  }
  return scoreChatModel(lower);
}

export function pickModel(ids: string[], kind: ModelKind): string | null {
  const sorted = [...ids].sort((a, b) => scoreModel(b, kind) - scoreModel(a, kind));
  return sorted[0] ?? null;
}

const modelCache = new Map<string, { model: string; at: number }>();
// Short TTL so a model loaded/unloaded in LM Studio is picked up quickly.
const MODEL_CACHE_TTL_MS = 15_000;

export async function resolveModelCached(
  key: string,
  list: () => Promise<string[]>,
  kind: ModelKind,
): Promise<string> {
  const cached = modelCache.get(key);
  if (cached && Date.now() - cached.at < MODEL_CACHE_TTL_MS) return cached.model;
  const ids = await list();
  const model = pickModel(ids, kind);
  if (!model) {
    throw new Error("The provider is reachable, but no suitable model was found in its model list.");
  }
  modelCache.set(key, { model, at: Date.now() });
  return model;
}

/** Best-effort extraction of a readable error message from a failed upstream response. */
export async function errorFrom(response: Response, fallback: string): Promise<string> {
  const body = await response.text().catch(() => "");
  const trimmed = body.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: { message?: string } };
      if (parsed.error?.message) return parsed.error.message;
    } catch {
      // not JSON — fall through
    }
    if (trimmed.length < 300) return trimmed;
  }
  return fallback;
}
