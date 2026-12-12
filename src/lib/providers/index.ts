/**
 * Provider registry: resolves capability configs into concrete provider
 * instances. The chat LLM supports OpenAI-compatible, Anthropic, and Gemini;
 * embeddings/STT/TTS use the OpenAI-compatible surface (local servers or cloud).
 */

import { getConfig, type CapabilityConfig } from "@/lib/config";
import {
  AnthropicChatProvider,
} from "./anthropic";
import { GoogleChatProvider } from "./google";
import { KokoroTtsProvider } from "./kokoro";
import {
  OpenAiCompatibleChatProvider,
  OpenAiCompatibleEmbeddingProvider,
  OpenAiCompatibleSttProvider,
  OpenAiCompatibleTtsProvider,
} from "./openai-compatible";
import type { ChatProvider, EmbeddingProvider, SttProvider, TtsProvider } from "./types";

export function getAgentName(): string {
  return getConfig().agentName;
}

export function createChatProvider(config: CapabilityConfig): ChatProvider {
  switch (config.provider) {
    case "anthropic":
      return new AnthropicChatProvider(config);
    case "google":
      return new GoogleChatProvider(config);
    case "openai-compatible":
      return new OpenAiCompatibleChatProvider(config);
    default:
      throw new Error(`Unsupported chat provider: ${config.provider}`);
  }
}

export function resolveChatProvider(): ChatProvider {
  return createChatProvider(getConfig().llm);
}

export function resolveEmbeddingProvider(): EmbeddingProvider | null {
  const config = getConfig().embed;
  if (config.provider === "none") return null;
  if (config.provider !== "openai-compatible") {
    throw new Error("Embeddings are only supported with openai-compatible providers.");
  }
  return new OpenAiCompatibleEmbeddingProvider(config);
}

export function resolveSttProvider(): SttProvider | null {
  const config = getConfig().stt;
  if (config.provider === "none") return null;
  if (config.provider !== "openai-compatible") {
    throw new Error("Speech-to-text is only supported with openai-compatible providers.");
  }
  return new OpenAiCompatibleSttProvider(config);
}

export function resolveTtsProvider(): TtsProvider | null {
  const config = getConfig().tts;
  switch (config.provider) {
    case "kokoro":
      return new KokoroTtsProvider(config);
    case "openai-compatible":
      return new OpenAiCompatibleTtsProvider(config);
    case "browser":
      return null;
  }
}
