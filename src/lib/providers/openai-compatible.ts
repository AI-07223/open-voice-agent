/**
 * Universal OpenAI-compatible adapter.
 *
 * One implementation covers LM Studio, Ollama, vLLM, OpenAI, Groq, OpenRouter,
 * Together, Mistral, Fireworks, DeepSeek and any other service exposing the
 * OpenAI REST surface: `/chat/completions`, `/embeddings`,
 * `/audio/transcriptions`, `/audio/speech`, `/models`.
 *
 * The API key is optional: it is only sent when configured, so keyless local
 * servers (LM Studio, Ollama) work out of the box.
 */

import type { CapabilityConfig, TtsConfig } from "@/lib/config";
import {
  errorFrom,
  resolveModelCached,
  type ChatProvider,
  type EmbeddingProvider,
  type ProviderMessage,
  type ProviderStreamOptions,
  type SttProvider,
  type TtsProvider,
} from "./types";

function authHeaders(config: CapabilityConfig, json = true): Record<string, string> {
  const headers: Record<string, string> = json ? { "Content-Type": "application/json" } : {};
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
  return headers;
}

class ModelLister {
  constructor(private config: CapabilityConfig) {}

  async listModels(): Promise<string[]> {
    const response = await fetch(`${this.config.baseUrl}/models`, {
      cache: "no-store",
      headers: authHeaders(this.config, false),
    });
    if (!response.ok) {
      throw new Error(
        await errorFrom(
          response,
          `Provider at ${this.config.baseUrl} is not reachable (HTTP ${response.status}). Start the local server or check the settings.`,
        ),
      );
    }
    const payload = (await response.json()) as { data?: Array<{ id?: string }> };
    return (payload.data ?? []).map((item) => item.id ?? "").filter(Boolean);
  }
}

async function* parseSse(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let parsed: { choices?: Array<{ delta?: { content?: string } }>; error?: { message?: string } };
      try {
        parsed = JSON.parse(data) as typeof parsed;
      } catch {
        continue; // malformed SSE line — ignore
      }
      if (parsed.error?.message) throw new Error(parsed.error.message);
      const delta = parsed.choices?.[0]?.delta?.content ?? "";
      if (delta) yield delta;
    }
  }
}

export class OpenAiCompatibleChatProvider implements ChatProvider {
  readonly kind = "openai-compatible" as const;
  private lister: ModelLister;

  constructor(private config: CapabilityConfig) {
    this.lister = new ModelLister(config);
  }

  get baseUrl(): string {
    return this.config.baseUrl;
  }

  listModels(): Promise<string[]> {
    return this.lister.listModels();
  }

  async resolveModel(): Promise<string> {
    if (this.config.model) return this.config.model;
    return resolveModelCached(`chat|${this.config.baseUrl}|${this.config.apiKey}`, () => this.listModels(), "chat");
  }

  async streamChat(messages: ProviderMessage[], opts?: ProviderStreamOptions): Promise<AsyncGenerator<string>> {
    const model = await this.resolveModel();
    const response = await fetch(`${this.config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: authHeaders(this.config),
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.7,
        stream: true,
        max_tokens: opts?.maxTokens,
      }),
    });
    if (!response.ok) {
      throw new Error(
        await errorFrom(response, `Chat request failed (HTTP ${response.status}). Check the model and settings.`),
      );
    }
    if (!response.body) throw new Error("Provider returned an empty stream.");
    return parseSse(response.body);
  }

  async completeChat(messages: ProviderMessage[], opts?: ProviderStreamOptions): Promise<string> {
    const model = await this.resolveModel();
    const response = await fetch(`${this.config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: authHeaders(this.config),
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.3,
        stream: false,
        max_tokens: opts?.maxTokens,
      }),
    });
    if (!response.ok) {
      throw new Error(await errorFrom(response, `Chat request failed (HTTP ${response.status}).`));
    }
    const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return (payload.choices?.[0]?.message?.content ?? "").trim();
  }
}

export class OpenAiCompatibleEmbeddingProvider implements EmbeddingProvider {
  readonly kind = "openai-compatible" as const;
  private lister: ModelLister;

  constructor(private config: CapabilityConfig) {
    this.lister = new ModelLister(config);
  }

  get baseUrl(): string {
    return this.config.baseUrl;
  }

  listModels(): Promise<string[]> {
    return this.lister.listModels();
  }

  async resolveModel(): Promise<string> {
    if (this.config.model) return this.config.model;
    return resolveModelCached(`embed|${this.config.baseUrl}|${this.config.apiKey}`, () => this.listModels(), "embed");
  }

  async embed(texts: string[]): Promise<number[][]> {
    const model = await this.resolveModel();
    const response = await fetch(`${this.config.baseUrl}/embeddings`, {
      method: "POST",
      headers: authHeaders(this.config),
      body: JSON.stringify({ model, input: texts }),
    });
    if (!response.ok) {
      throw new Error(await errorFrom(response, `Embeddings request failed (HTTP ${response.status}).`));
    }
    const payload = (await response.json()) as { data?: Array<{ embedding?: number[] }> };
    return (payload.data ?? []).map((item) => item.embedding ?? []);
  }
}

export class OpenAiCompatibleSttProvider implements SttProvider {
  readonly kind = "openai-compatible" as const;
  private lister: ModelLister;

  constructor(private config: CapabilityConfig) {
    this.lister = new ModelLister(config);
  }

  get baseUrl(): string {
    return this.config.baseUrl;
  }

  listModels(): Promise<string[]> {
    return this.lister.listModels();
  }

  async resolveModel(): Promise<string> {
    if (this.config.model) return this.config.model;
    return resolveModelCached(`stt|${this.config.baseUrl}|${this.config.apiKey}`, () => this.listModels(), "stt");
  }

  async transcribe(audio: Blob, mimeType: string): Promise<string> {
    const model = await this.resolveModel();
    const extension = mimeType.includes("webm") ? "webm" : mimeType.includes("wav") ? "wav" : "bin";
    const form = new FormData();
    form.append("file", audio, `recording.${extension}`);
    if (model) form.append("model", model);
    const response = await fetch(`${this.config.baseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: authHeaders(this.config, false),
      body: form,
    });
    if (!response.ok) {
      throw new Error(await errorFrom(response, `Transcription request failed (HTTP ${response.status}).`));
    }
    const payload = (await response.json()) as { text?: string };
    return (payload.text ?? "").trim();
  }
}

export class OpenAiCompatibleTtsProvider implements TtsProvider {
  readonly kind = "openai-compatible" as const;

  constructor(private config: TtsConfig) {}

  async synthesize(text: string): Promise<Uint8Array<ArrayBuffer>> {
    const model = this.config.model || "tts-1";
    const response = await fetch(`${this.config.baseUrl}/audio/speech`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {}),
      },
      body: JSON.stringify({ model, input: text, voice: this.config.voice || "alloy" }),
    });
    if (!response.ok) {
      throw new Error(await errorFrom(response, `Speech synthesis request failed (HTTP ${response.status}).`));
    }
    return new Uint8Array(await response.arrayBuffer()) as Uint8Array<ArrayBuffer>;
  }
}
