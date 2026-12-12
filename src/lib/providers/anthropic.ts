/**
 * Native Anthropic Messages API adapter (Anthropic is not OpenAI-compatible).
 */

import type { CapabilityConfig } from "@/lib/config";
import {
  errorFrom,
  resolveModelCached,
  type ChatProvider,
  type ProviderMessage,
  type ProviderStreamOptions,
} from "./types";

const ANTHROPIC_VERSION = "2023-06-01";

export class AnthropicChatProvider implements ChatProvider {
  readonly kind = "anthropic" as const;

  constructor(private config: CapabilityConfig) {}

  get baseUrl(): string {
    return this.config.baseUrl;
  }

  private headers(): Record<string, string> {
    if (!this.config.apiKey) {
      throw new Error("Anthropic requires an API key. Set it in the settings.");
    }
    return {
      "Content-Type": "application/json",
      "x-api-key": this.config.apiKey,
      "anthropic-version": ANTHROPIC_VERSION,
    };
  }

  private splitMessages(messages: ProviderMessage[]): { system: string; messages: ProviderMessage[] } {
    const systemParts: string[] = [];
    const rest: ProviderMessage[] = [];
    for (const message of messages) {
      if (message.role === "system") systemParts.push(message.content);
      else rest.push(message);
    }
    return { system: systemParts.join("\n\n"), messages: rest };
  }

  async listModels(): Promise<string[]> {
    const response = await fetch(`${this.config.baseUrl}/models`, { headers: this.headers() });
    if (!response.ok) {
      throw new Error(await errorFrom(response, `Anthropic models request failed (HTTP ${response.status}).`));
    }
    const payload = (await response.json()) as { data?: Array<{ id?: string }> };
    return (payload.data ?? []).map((item) => item.id ?? "").filter(Boolean);
  }

  async resolveModel(): Promise<string> {
    if (this.config.model) return this.config.model;
    return resolveModelCached(`chat|${this.config.baseUrl}|${this.config.apiKey}`, () => this.listModels(), "chat");
  }

  async streamChat(messages: ProviderMessage[], opts?: ProviderStreamOptions): Promise<AsyncGenerator<string>> {
    const model = await this.resolveModel();
    const { system, messages: rest } = this.splitMessages(messages);
    const response = await fetch(`${this.config.baseUrl}/messages`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        model,
        max_tokens: opts?.maxTokens ?? 1024,
        system: system || undefined,
        messages: rest,
        stream: true,
      }),
    });
    if (!response.ok) {
      throw new Error(await errorFrom(response, `Anthropic chat request failed (HTTP ${response.status}).`));
    }
    if (!response.body) throw new Error("Anthropic returned an empty stream.");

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
        let event = "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed.startsWith("event:")) {
            event = trimmed.slice(6).trim();
            continue;
          }
          if (!trimmed.startsWith("data:")) continue;
          const data = trimmed.slice(5).trim();
          if (!data) continue;
          let parsed: {
            type?: string;
            error?: { message?: string };
            delta?: { type?: string; text?: string };
          };
          try {
            parsed = JSON.parse(data) as typeof parsed;
          } catch {
            continue;
          }
          if (event === "error" || parsed.type === "error") {
            throw new Error(parsed.error?.message ?? "Anthropic stream error.");
          }
          if (parsed.type === "content_block_delta" && parsed.delta?.type === "text_delta" && parsed.delta.text) {
            yield parsed.delta.text;
          }
        }
      }
    })();
  }

  async completeChat(messages: ProviderMessage[], opts?: ProviderStreamOptions): Promise<string> {
    const model = await this.resolveModel();
    const { system, messages: rest } = this.splitMessages(messages);
    const response = await fetch(`${this.config.baseUrl}/messages`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        model,
        max_tokens: opts?.maxTokens ?? 2048,
        system: system || undefined,
        messages: rest,
        stream: false,
      }),
    });
    if (!response.ok) {
      throw new Error(await errorFrom(response, `Anthropic request failed (HTTP ${response.status}).`));
    }
    const payload = (await response.json()) as { content?: Array<{ type?: string; text?: string }> };
    return (payload.content ?? [])
      .map((block) => block.text ?? "")
      .join("")
      .trim();
  }
}
