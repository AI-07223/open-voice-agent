import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Central configuration for the voice agent.
 *
 * Precedence (highest wins):
 *   1. `data/config.json` (written by the in-app settings UI, gitignored)
 *   2. environment variables (.env.local)
 *   3. built-in defaults (local-first: LM Studio on 127.0.0.1:1234)
 *
 * The config file is read per request so settings changes apply without a restart.
 */

export type ProviderKind = "openai-compatible" | "anthropic" | "google";

export type CapabilityConfig = {
  /** Provider family. "none" disables the capability. */
  provider: ProviderKind | "none";
  /** Base URL of the provider API (no trailing slash). */
  baseUrl: string;
  /** API key. Empty string for keyless local servers. */
  apiKey: string;
  /** Explicit model id; empty string = auto-detect from the provider's model list. */
  model: string;
};

export type TtsProviderKind = "kokoro" | "openai-compatible" | "browser";

export type TtsConfig = {
  provider: TtsProviderKind;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Kokoro voice id (e.g. "af_heart") or provider voice name. */
  voice: string;
};

export type AppConfig = {
  agentName: string;
  llm: CapabilityConfig;
  embed: CapabilityConfig;
  stt: CapabilityConfig;
  tts: TtsConfig;
};

export const DEFAULT_BASE_URL = "http://127.0.0.1:1234/v1";
export const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1";
export const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

let configFile = path.join(process.cwd(), "data", "config.json");

/** Config file location; tests redirect this to a temp dir. */
export function setConfigFile(path: string): void {
  configFile = path;
}

export function getConfigFile(): string {
  return configFile;
}

function env(name: string): string {
  return process.env[name]?.trim() ?? "";
}

function str(value: unknown, fallback: string): string {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed : fallback;
  }
  return fallback;
}

function defaultBaseUrl(provider: ProviderKind | "none", fallback: string): string {
  if (provider === "anthropic") return DEFAULT_ANTHROPIC_BASE_URL;
  if (provider === "google") return DEFAULT_GEMINI_BASE_URL;
  return fallback;
}

type RawCapability = Partial<Record<"provider" | "baseUrl" | "apiKey" | "model", unknown>>;

function resolveCapability(
  raw: RawCapability | undefined,
  envPrefix: string,
  defaultProvider: ProviderKind | "none",
  aliases: { baseUrl?: string[]; model?: string[] } = {},
): CapabilityConfig {
  const provider = (str(raw?.provider, "") || env(`${envPrefix}_PROVIDER`) || defaultProvider) as ProviderKind | "none";
  const aliasBaseUrl = (aliases.baseUrl ?? []).map(env).find(Boolean) ?? "";
  const baseUrl = str(raw?.baseUrl, env(`${envPrefix}_BASE_URL`) || aliasBaseUrl || defaultBaseUrl(provider, DEFAULT_BASE_URL));
  const apiKey = str(raw?.apiKey, env(`${envPrefix}_API_KEY`));
  // An explicit model in the config file wins even when empty (empty = auto-detect).
  // This lets the settings UI switch back to auto while an env var still pins a model.
  const explicitModel = typeof raw?.model === "string" ? raw.model.trim() : null;
  const model =
    explicitModel !== null
      ? explicitModel
      : env(`${envPrefix}_MODEL`) || ((aliases.model ?? []).map(env).find(Boolean) ?? "");
  return { provider, baseUrl, apiKey, model };
}

type RawTts = Partial<Record<"provider" | "baseUrl" | "apiKey" | "model" | "voice", unknown>>;

function resolveTts(raw: RawTts | undefined): TtsConfig {
  const provider = (str(raw?.provider, "") || env("TTS_PROVIDER") || "kokoro") as TtsProviderKind;
  return {
    provider,
    baseUrl: str(raw?.baseUrl, env("TTS_BASE_URL") || DEFAULT_BASE_URL),
    apiKey: str(raw?.apiKey, env("TTS_API_KEY")),
    model: str(raw?.model, env("TTS_MODEL")),
    voice: str(raw?.voice, env("TTS_VOICE") || "af_heart"),
  };
}

function loadConfigFile(): Record<string, unknown> | null {
  try {
    const raw = readFileSync(configFile, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function getConfig(): AppConfig {
  const file = loadConfigFile() ?? {};
  const llmRaw = file.llm as RawCapability | undefined;
  const embedRaw = file.embed as RawCapability | undefined;
  const sttRaw = file.stt as RawCapability | undefined;
  const ttsRaw = file.tts as RawTts | undefined;

  return {
    agentName: str(file.agentName, env("AGENT_NAME") || "Atlas"),
    llm: resolveCapability(llmRaw, "LLM", "openai-compatible", {
      baseUrl: ["LM_STUDIO_BASE_URL"],
      model: ["LM_STUDIO_MODEL"],
    }),
    embed: resolveCapability(embedRaw, "EMBED", "openai-compatible"),
    stt: resolveCapability(sttRaw, "STT", "openai-compatible"),
    tts: resolveTts(ttsRaw),
  };
}

/** Shallow-merge a partial config (top-level keys, deep-merged for capability objects) into the config file. */
export function updateConfigFile(patch: Record<string, unknown>): void {
  const raw = loadConfigFile() ?? {};
  const next: Record<string, unknown> = { ...raw };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || value === null) continue;
    if (typeof value === "object" && !Array.isArray(value)) {
      const existing =
        next[key] && typeof next[key] === "object" && !Array.isArray(next[key])
          ? (next[key] as Record<string, unknown>)
          : {};
      next[key] = { ...existing, ...(value as Record<string, unknown>) };
    } else {
      next[key] = value;
    }
  }
  mkdirSync(path.dirname(configFile), { recursive: true });
  writeFileSync(configFile, `${JSON.stringify(next, null, 2)}\n`, "utf8");
}

/** Config view safe to send to the browser: no API keys, only whether one is set. */
export type SanitizedConfig = {
  agentName: string;
  llm: CapabilityConfig & { hasKey: boolean };
  embed: CapabilityConfig & { hasKey: boolean };
  stt: CapabilityConfig & { hasKey: boolean };
  tts: TtsConfig & { hasKey: boolean };
};

export function sanitizeConfig(config: AppConfig): SanitizedConfig {
  const cap = (c: CapabilityConfig) => ({ ...c, apiKey: "", hasKey: Boolean(c.apiKey) });
  return {
    agentName: config.agentName,
    llm: cap(config.llm),
    embed: cap(config.embed),
    stt: cap(config.stt),
    tts: { ...config.tts, apiKey: "", hasKey: Boolean(config.tts.apiKey) },
  };
}
