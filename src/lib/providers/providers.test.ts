import { afterEach, describe, expect, it, vi } from "vitest";

import type { CapabilityConfig } from "@/lib/config";
import { AnthropicChatProvider } from "./anthropic";
import { GoogleChatProvider } from "./google";
import {
  OpenAiCompatibleChatProvider,
  OpenAiCompatibleEmbeddingProvider,
} from "./openai-compatible";
import { pickModel } from "./types";

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function openAiConfig(overrides: Partial<CapabilityConfig> = {}): CapabilityConfig {
  return {
    provider: "openai-compatible",
    baseUrl: "http://test.local/v1",
    apiKey: "",
    model: "test-model",
    ...overrides,
  };
}

async function collect(generator: AsyncGenerator<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const delta of generator) out.push(delta);
  return out;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("OpenAiCompatibleChatProvider", () => {
  it("streams deltas from SSE until [DONE]", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      sseResponse([
        `data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n`,
        `data: {"choices":[{"delta":{"content":"lo"}}]}\n\n`,
        "data: [DONE]\n\n",
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new OpenAiCompatibleChatProvider(openAiConfig());
    const stream = await provider.streamChat([{ role: "user", content: "hi" }]);
    const deltas = await collect(stream);

    expect(deltas).toEqual(["Hel", "lo"]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://test.local/v1/chat/completions");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: "test-model", stream: true, temperature: 0.7 });
    expect(body.messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("only sends the Authorization header when an api key is configured", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sseResponse(["data: [DONE]\n\n"]));
    vi.stubGlobal("fetch", fetchMock);

    await new OpenAiCompatibleChatProvider(openAiConfig()).streamChat([{ role: "user", content: "hi" }]);
    const noKeyHeaders = (fetchMock.mock.calls[0] as [string, RequestInit])[1].headers as Record<string, string>;
    expect(noKeyHeaders.Authorization).toBeUndefined();

    const withKey = new OpenAiCompatibleChatProvider(openAiConfig({ apiKey: "sk-123" }));
    await withKey.streamChat([{ role: "user", content: "hi" }]);
    const keyHeaders = (fetchMock.mock.calls[1] as [string, RequestInit])[1].headers as Record<string, string>;
    expect(keyHeaders.Authorization).toBe("Bearer sk-123");
  });

  it("throws a friendly error when the upstream is not ok", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ error: { message: "nope" } }, 401)));
    const provider = new OpenAiCompatibleChatProvider(openAiConfig());
    await expect(provider.streamChat([{ role: "user", content: "hi" }])).rejects.toThrow("nope");
  });

  it("throws on upstream error events inside the SSE stream", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(sseResponse([`data: {"error":{"message":"overloaded"}}\n\n`])),
    );
    const provider = new OpenAiCompatibleChatProvider(openAiConfig());
    const stream = await provider.streamChat([{ role: "user", content: "hi" }]);
    await expect(collect(stream)).rejects.toThrow("overloaded");
  });

  it("completeChat returns the first choice's content", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ choices: [{ message: { content: "  reply  " } }] })),
    );
    const provider = new OpenAiCompatibleChatProvider(openAiConfig());
    const text = await provider.completeChat([{ role: "user", content: "hi" }]);
    expect(text).toBe("reply");
    const body = JSON.parse(String((vi.mocked(fetch).mock.calls[0] as [string, RequestInit])[1].body));
    expect(body.stream).toBe(false);
    expect(body.temperature).toBe(0.3);
  });
});

describe("OpenAiCompatibleEmbeddingProvider", () => {
  it("posts to /embeddings and returns vectors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({ data: [{ embedding: [0.1, 0.2] }, { embedding: [0.3, 0.4] }] }),
      ),
    );
    const provider = new OpenAiCompatibleEmbeddingProvider(openAiConfig({ model: "embed-model" }));
    const vectors = await provider.embed(["a", "b"]);
    expect(vectors).toEqual([
      [0.1, 0.2],
      [0.3, 0.4],
    ]);
    const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://test.local/v1/embeddings");
    expect(JSON.parse(String(init.body))).toEqual({ model: "embed-model", input: ["a", "b"] });
  });
});

describe("AnthropicChatProvider", () => {
  const anthropicConfig: CapabilityConfig = {
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    apiKey: "sk-ant-test",
    model: "claude-sonnet-4-5",
  };

  it("sends native headers and splits the system prompt out of messages", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        sseResponse([
          'event: message_start\ndata: {"type":"message_start"}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new AnthropicChatProvider(anthropicConfig);
    const stream = await provider.streamChat([
      { role: "system", content: "You are Atlas." },
      { role: "user", content: "hello" },
    ]);
    expect(await collect(stream)).toEqual(["Hi"]);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("sk-ant-test");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    const body = JSON.parse(String(init.body));
    expect(body.system).toBe("You are Atlas.");
    expect(body.messages).toEqual([{ role: "user", content: "hello" }]);
    expect(body.max_tokens).toBe(1024);
    expect(body.stream).toBe(true);
  });

  it("throws on error events", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(sseResponse(['event: error\ndata: {"type":"error","error":{"message":"bad"}}\n\n'])),
    );
    const provider = new AnthropicChatProvider(anthropicConfig);
    const stream = await provider.streamChat([{ role: "user", content: "hi" }]);
    await expect(collect(stream)).rejects.toThrow("bad");
  });

  it("requires an api key", async () => {
    const provider = new AnthropicChatProvider({ ...anthropicConfig, apiKey: "" });
    await expect(provider.listModels()).rejects.toThrow(/API key/);
  });
});

describe("GoogleChatProvider", () => {
  const googleConfig: CapabilityConfig = {
    provider: "google",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    apiKey: "gk-test",
    model: "gemini-2.5-flash",
  };

  it("streams candidate parts and normalizes the model path", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        sseResponse([
          'data: {"candidates":[{"content":{"parts":[{"text":"Hi "}]}}]}\n\n',
          'data: {"candidates":[{"content":{"parts":[{"text":"there"}]}}]}\n\n',
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new GoogleChatProvider(googleConfig);
    const stream = await provider.streamChat([{ role: "system", content: "sys" }, { role: "user", content: "yo" }]);
    expect(await collect(stream)).toEqual(["Hi ", "there"]);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
    );
    const headers = init.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe("gk-test");
    const body = JSON.parse(String(init.body));
    expect(body.systemInstruction).toEqual({ parts: [{ text: "sys" }] });
    expect(body.contents).toEqual([{ role: "user", parts: [{ text: "yo" }] }]);
  });

  it("maps assistant messages to the model role", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([])));
    const provider = new GoogleChatProvider(googleConfig);
    await collect(
      await provider.streamChat([
        { role: "assistant", content: "prev" },
        { role: "user", content: "next" },
      ]),
    );
    const body = JSON.parse(String((vi.mocked(fetch).mock.calls[0] as [string, RequestInit])[1].body));
    expect(body.contents).toEqual([
      { role: "model", parts: [{ text: "prev" }] },
      { role: "user", parts: [{ text: "next" }] },
    ]);
  });

  it("listModels strips the models/ prefix", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ models: [{ name: "models/gemini-2.5-flash" }, { name: "models/gemini-2.0-flash" }] })),
    );
    const provider = new GoogleChatProvider(googleConfig);
    expect(await provider.listModels()).toEqual(["gemini-2.5-flash", "gemini-2.0-flash"]);
  });
});

describe("pickModel", () => {
  it("skips embedding/whisper models when picking a chat model", () => {
    const ids = ["text-embedding-nomic-embed-text-v1.5", "whisper-small", "hermes-3-llama-3.1-8b", "gpt-oss-20b"];
    expect(pickModel(ids, "chat")).toBe("hermes-3-llama-3.1-8b");
  });

  it("prefers the fastest chat model: small/flash over big dense models", () => {
    const ids = [
      "openai/gpt-oss-20b",
      "qwen/qwen3.8-27b",
      "glm-4.7-flash-reap-23b-a3b",
      "google/gemma-4-12b-qat",
      "tiny-agent-a-0.5b",
    ];
    expect(pickModel(ids, "chat")).toBe("tiny-agent-a-0.5b");
  });

  it("caps model size: an 8B beats a 23B MoE because load/swap cost dominates", () => {
    const ids = ["glm-4.7-flash-reap-23b-a3b", "hermes-3-llama-3.1-8b", "zai-org/glm-4.6v-flash"];
    expect(pickModel(ids, "chat")).toBe("hermes-3-llama-3.1-8b");
  });

  it("penalizes slow reasoning/uncensored variants", () => {
    const ids = [
      "hermes-3-llama-3.1-8b",
      "l3.1-dark-reasoning-lewdplay-evo-hermes-r1-uncensored-8b-i1",
      "qwen3.5-14b-a3b-claude-4.6-opus-reasoning-distilled-reap",
    ];
    expect(pickModel(ids, "chat")).toBe("hermes-3-llama-3.1-8b");
  });

  it("prefers embedding models for the embed kind", () => {
    const ids = ["hermes-3-llama-3.1-8b", "text-embedding-nomic-embed-text-v1.5"];
    expect(pickModel(ids, "embed")).toBe("text-embedding-nomic-embed-text-v1.5");
  });

  it("prefers small whisper models for the stt kind", () => {
    const ids = ["hermes-3-llama-3.1-8b", "whisper-large-v3-turbo", "whisper-base"];
    expect(pickModel(ids, "stt")).toBe("whisper-base");
  });

  it("returns null for an empty list", () => {
    expect(pickModel([], "chat")).toBeNull();
  });
});
