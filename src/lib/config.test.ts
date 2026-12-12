import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getConfig, getConfigFile, sanitizeConfig, setConfigFile, updateConfigFile } from "./config";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), "voice-agent-config-"));
  setConfigFile(path.join(tempDir, "config.json"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("getConfig", () => {
  it("returns local-first defaults when nothing is configured", () => {
    vi.stubEnv("LLM_BASE_URL", "");
    vi.stubEnv("LLM_PROVIDER", "");
    vi.stubEnv("AGENT_NAME", "");
    const config = getConfig();
    expect(config.agentName).toBe("Atlas");
    expect(config.llm).toEqual({
      provider: "openai-compatible",
      baseUrl: "http://127.0.0.1:1234/v1",
      apiKey: "",
      model: "",
    });
    expect(config.tts.provider).toBe("kokoro");
    expect(config.tts.voice).toBe("af_heart");
  });

  it("applies env overrides, with provider-specific default base URLs", () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    vi.stubEnv("LLM_API_KEY", "sk-test");
    vi.stubEnv("LLM_MODEL", "claude-sonnet-4-5");
    const config = getConfig();
    expect(config.llm.provider).toBe("anthropic");
    expect(config.llm.baseUrl).toBe("https://api.anthropic.com/v1");
    expect(config.llm.apiKey).toBe("sk-test");
    expect(config.llm.model).toBe("claude-sonnet-4-5");
  });

  it("honors legacy LM_STUDIO_* aliases for the LLM", () => {
    vi.stubEnv("LLM_BASE_URL", "");
    vi.stubEnv("LLM_MODEL", "");
    vi.stubEnv("LM_STUDIO_BASE_URL", "http://localhost:9999/v1");
    vi.stubEnv("LM_STUDIO_MODEL", "legacy-model");
    const config = getConfig();
    expect(config.llm.baseUrl).toBe("http://localhost:9999/v1");
    expect(config.llm.model).toBe("legacy-model");
  });

  it("lets the config file override env values", () => {
    vi.stubEnv("LLM_MODEL", "env-model");
    vi.stubEnv("EMBED_PROVIDER", "none");
    writeFileSync(getConfigFile(), JSON.stringify({ llm: { model: "file-model" } }), "utf8");
    const config = getConfig();
    expect(config.llm.model).toBe("file-model");
    expect(config.embed.provider).toBe("none");
  });

  it("an explicit empty model in the config file switches back to auto-detect", () => {
    vi.stubEnv("LLM_MODEL", "env-pinned-model");
    writeFileSync(getConfigFile(), JSON.stringify({ llm: { model: "" } }), "utf8");
    const config = getConfig();
    expect(config.llm.model).toBe("");
  });

  it("deep-merges partial capability objects from the config file", () => {
    writeFileSync(
      getConfigFile(),
      JSON.stringify({ llm: { provider: "google", apiKey: "gk" }, agentName: "Zoe" }),
      "utf8",
    );
    const config = getConfig();
    expect(config.llm.provider).toBe("google");
    expect(config.llm.apiKey).toBe("gk");
    expect(config.llm.baseUrl).toBe("https://generativelanguage.googleapis.com/v1beta");
    expect(config.agentName).toBe("Zoe");
  });
});

describe("updateConfigFile", () => {
  it("writes merged config and preserves untouched capabilities", () => {
    writeFileSync(getConfigFile(), JSON.stringify({ agentName: "A", llm: { model: "m1", apiKey: "k" } }), "utf8");
    updateConfigFile({ llm: { model: "m2" }, embed: { provider: "none" } });
    const raw = JSON.parse(readFileSync(getConfigFile(), "utf8"));
    expect(raw.llm).toEqual({ model: "m2", apiKey: "k" });
    expect(raw.embed).toEqual({ provider: "none" });
    expect(raw.agentName).toBe("A");
  });

  it("allows clearing an api key with an empty string", () => {
    writeFileSync(getConfigFile(), JSON.stringify({ llm: { apiKey: "k" } }), "utf8");
    updateConfigFile({ llm: { apiKey: "" } });
    const raw = JSON.parse(readFileSync(getConfigFile(), "utf8"));
    expect(raw.llm.apiKey).toBe("");
  });
});

describe("sanitizeConfig", () => {
  it("never exposes api keys", () => {
    vi.stubEnv("LLM_API_KEY", "super-secret");
    vi.stubEnv("TTS_API_KEY", "tts-secret");
    const sanitized = sanitizeConfig(getConfig());
    expect(sanitized.llm.apiKey).toBe("");
    expect(sanitized.llm.hasKey).toBe(true);
    expect(sanitized.tts.apiKey).toBe("");
    expect(sanitized.tts.hasKey).toBe(true);
    expect(JSON.stringify(sanitized)).not.toContain("super-secret");
    expect(JSON.stringify(sanitized)).not.toContain("tts-secret");
  });
});

