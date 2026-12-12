/**
 * Native Google Gemini adapter (Generative Language API).
 */

import type { CapabilityConfig } from "@/lib/config";
import {
  errorFrom,
  resolveModelCached,
  type ChatProvider,
  type ProviderMessage,
  type ProviderStreamOptions,
} from "./types";

type GeminiContent = { role: "user" | "model"; parts: Array<{ text: string }> };

export class GoogleChatProvider implements ChatProvider {
  readonly kind = "google" as const;

  constructor(private config: CapabilityConfig) {}

  get baseUrl(): string {
    return this.config.baseUrl;
  }

  private modelPath(model: string): string {
    return model.startsWith("models/") ? model : `models/${model}`;
  }

  private headers(): Record<string, string> {
    if (!this.config.apiKey) {
      throw new Error("Google Gemini requires an API key. Set it in the settings.");
    }
    return { "Content-Type": "application/json", "x-goog-api-key": this.config.apiKey };
  }

  async listModels(): Promise<string[]> {
    const response = await fetch(`${this.config.baseUrl}/models?pageSize=200`, { headers: this.headers() });
    if (!response.ok) {
      throw new Error(await errorFrom(response, `Gemini models request failed (HTTP ${response.status}).`));
    }
    const payload = (await response.json()) as { models?: Array<{ name?: string }> };
    return (payload.models ?? [])
      .map((item) => (item.name ?? "").replace(/^models\//, ""))
      .filter(Boolean);
  }

  async resolveModel(): Promise<string> {
    if (this.config.model) return this.config.model;
    return resolveModelCached(`chat|${this.config.baseUrl}|${this.config.apiKey}`, () => this.listModels(), "chat");
  }

  private buildBody(messages: ProviderMessage[], maxTokens?: number) {
    const systemParts: string[] = [];
    const contents: GeminiContent[] = [];
    for (const message of messages) {
      if (message.role === "system") {
        systemParts.push(message.content);
        continue;
      }
      contents.push({ role: message.role === "assistant" ? "model" : "user", parts: [{ text: message.content }] });
    }
    return {
      systemInstruction: systemParts.length ? { parts: [{ text: systemParts.join("\n\n") }] } : undefined,
      contents,
      generationConfig: { maxOutputTokens: maxTokens ?? 1024 },
    };
  }

  async streamChat(messages: ProviderMessage[], opts?: ProviderStreamOptions): Promise<AsyncGenerator<string>> {
    const model = await this.resolveModel();
    const response = await fetch(`${this.baseUrl}/${this.modelPath(model)}:streamGenerateContent?alt=sse`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(this.buildBody(messages, opts?.maxTokens)),
    });
    if (!response.ok) {
      throw new Error(await errorFrom(response, `Gemini request failed (HTTP ${response.status}).`));
    }
    if (!response.body) throw new Error("Gemini returned an empty stream.");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    return (async function* () {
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
          try {
            const parsed = JSON.parse(data) as {
              candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
            };
            for (const part of parsed.candidates?.[0]?.content?.parts ?? []) {
              if (part.text) yield part.text;
            }
          } catch {
            continue;
          }
        }
      }
    })();
  }

  async completeChat(messages: ProviderMessage[], opts?: ProviderStreamOptions): Promise<string> {
    const model = await this.resolveModel();
    const response = await fetch(`${this.baseUrl}/${this.modelPath(model)}:generateContent`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(this.buildBody(messages, opts?.maxTokens ?? 2048)),
    });
    if (!response.ok) {
      throw new Error(await errorFrom(response, `Gemini request failed (HTTP ${response.status}).`));
    }
    const payload = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return (payload.candidates?.[0]?.content?.parts ?? [])
      .map((part) => part.text ?? "")
      .join("")
      .trim();
  }
}
