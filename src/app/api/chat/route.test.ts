import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/chat/route";
import type { Conversation } from "@/lib/types";

vi.mock("@/lib/providers", () => ({
  getAgentName: vi.fn(() => "Atlas"),
  resolveChatProvider: vi.fn(),
}));

const memoryMock = vi.hoisted(() => ({
  getOrCreateConversation: vi.fn(),
  appendUserMessage: vi.fn(),
  appendAssistantMessage: vi.fn(),
  buildSystemPrompt: vi.fn(() => "system prompt"),
  recentMessages: vi.fn(() => []),
}));

vi.mock("@/lib/memory", () => memoryMock);

import { resolveChatProvider } from "@/lib/providers";

const fakeConversation: Conversation = {
  id: "c1",
  title: "New conversation",
  createdAt: 1,
  updatedAt: 1,
  summary: "",
  facts: [],
  messages: [],
};

async function* deltas(chunks: string[]): AsyncGenerator<string> {
  for (const chunk of chunks) yield chunk;
}

function chatRequest(message: string, conversationId?: string): NextRequest {
  return new NextRequest("http://localhost/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, conversationId }),
  });
}

async function sseEvents(response: Response): Promise<Array<Record<string, unknown>>> {
  const text = await response.text();
  return text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => JSON.parse(line.slice(5).trim()) as Record<string, unknown>);
}

describe("POST /api/chat", () => {
  it("emits meta → deltas → done and persists the reply", async () => {
    vi.mocked(resolveChatProvider).mockReturnValue({
      resolveModel: vi.fn(async () => "model-x"),
      streamChat: vi.fn(async () => deltas(["Hel", "lo!"])),
    } as never);
    memoryMock.getOrCreateConversation.mockResolvedValue(fakeConversation);

    const response = await POST(chatRequest("hi", "c1"));
    expect(response.status).toBe(200);
    const events = await sseEvents(response);

    expect(events[0]).toMatchObject({ type: "meta", conversationId: "c1", agentName: "Atlas", model: "model-x" });
    expect(events.slice(1, 3)).toEqual([{ type: "delta", text: "Hel" }, { type: "delta", text: "lo!" }]);
    expect(events[3]).toMatchObject({ type: "done", reply: "Hello!", conversationId: "c1" });
    expect(memoryMock.appendUserMessage).toHaveBeenCalledWith(fakeConversation, "hi");
    expect(memoryMock.appendAssistantMessage).toHaveBeenCalledWith(fakeConversation, "Hello!");
  });

  it("returns 400 for a missing message", async () => {
    const response = await POST(chatRequest("   "));
    expect(response.status).toBe(400);
  });

  it("returns 502 with a friendly error when the provider is unreachable", async () => {
    vi.mocked(resolveChatProvider).mockReturnValue({
      resolveModel: vi.fn(async () => {
        throw new Error("Provider at http://127.0.0.1:1234/v1 is not reachable (HTTP 0).");
      }),
    } as never);
    const response = await POST(chatRequest("hi"));
    expect(response.status).toBe(502);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toContain("not reachable");
  });

  it("sends an error event when the stream fails mid-flight", async () => {
    vi.mocked(resolveChatProvider).mockReturnValue({
      resolveModel: vi.fn(async () => "model-x"),
      streamChat: vi.fn(async () => deltas(["partial"])),
    } as never);
    // appendAssistantMessage throws → error event instead of done.
    memoryMock.appendAssistantMessage.mockRejectedValueOnce(new Error("disk full"));

    const response = await POST(chatRequest("hi", "c1"));
    const events = await sseEvents(response);
    expect(events.at(-1)).toMatchObject({ type: "error", error: "disk full" });
  });
});
