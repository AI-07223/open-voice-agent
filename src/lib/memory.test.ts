import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  appendAssistantMessage,
  appendUserMessage,
  createConversation,
  deleteConversation,
  getOrCreateConversation,
  listConversations,
  loadConversation,
  recentMessages,
  renameConversation,
} from "./memory";

vi.mock("@/lib/providers", () => ({
  resolveChatProvider: vi.fn(),
}));

import { resolveChatProvider } from "@/lib/providers";

let tempDir: string;
const completeChatMock = vi.fn();

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), "voice-agent-memory-"));
  process.env.VOICE_AGENT_DATA_DIR = tempDir;
  completeChatMock.mockReset();
  vi.mocked(resolveChatProvider).mockReturnValue({ completeChat: completeChatMock } as never);
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  delete process.env.VOICE_AGENT_DATA_DIR;
});

describe("conversation lifecycle", () => {
  it("creates, saves, and loads a conversation round-trip", async () => {
    const conversation = await createConversation();
    expect(conversation.messages).toEqual([]);
    const loaded = await loadConversation(conversation.id);
    expect(loaded?.id).toBe(conversation.id);
    await expect(loadConversation("missing")).resolves.toBeNull();
  });

  it("getOrCreateConversation creates on miss and reuses on hit", async () => {
    const created = await getOrCreateConversation("nonexistent");
    expect(created.messages).toEqual([]);
    const again = await getOrCreateConversation(created.id);
    expect(again.id).toBe(created.id);
  });

  it("sets the title from the first user message", async () => {
    const conversation = await createConversation();
    await appendUserMessage(conversation, "Help me plan my week");
    expect(conversation.title).toBe("Help me plan my week");
    const loaded = await loadConversation(conversation.id);
    expect(loaded?.title).toBe("Help me plan my week");
  });

  it("recentMessages returns only the last N messages", async () => {
    const conversation = await createConversation();
    for (let i = 0; i < 20; i += 1) {
      await appendUserMessage(conversation, `m${i}`);
    }
    const recent = recentMessages(conversation, 5);
    expect(recent).toHaveLength(5);
    expect(recent[0].content).toBe("m15");
  });

  it("renames and deletes conversations", async () => {
    const conversation = await createConversation();
    await renameConversation(conversation, "  New name  ");
    expect(conversation.title).toBe("New name");
    await deleteConversation(conversation.id);
    expect(await loadConversation(conversation.id)).toBeNull();
    // Deleting a missing conversation is a no-op.
    await expect(deleteConversation("missing")).resolves.toBeUndefined();
  });

  it("lists conversations sorted by most recent, with message counts", async () => {
    const first = await createConversation();
    const second = await createConversation();
    await appendUserMessage(first, "older chat");
    const metas = await listConversations();
    expect(metas).toHaveLength(2);
    expect(metas[0].id).toBe(first.id);
    expect(metas[0].messageCount).toBe(1);
    expect(metas.some((meta) => meta.id === second.id)).toBe(true);
  });
});

describe("summarization", () => {
  it("refreshes memory once enough messages accumulate", async () => {
    completeChatMock.mockResolvedValue(JSON.stringify({ summary: "About hiking.", facts: ["likes hiking"] }));
    const conversation = await createConversation();
    for (let i = 0; i < 8; i += 1) {
      await appendUserMessage(conversation, `user ${i}`);
      await appendAssistantMessage(conversation, `assistant ${i}`);
    }
    expect(completeChatMock).toHaveBeenCalledTimes(1);
    expect(conversation.summary).toBe("About hiking.");
    expect(conversation.facts).toContain("likes hiking");
  });

  it("keeps old memory when the provider output is not JSON", async () => {
    completeChatMock.mockResolvedValue("sorry, no json here");
    const conversation = await createConversation();
    conversation.summary = "Existing summary.";
    conversation.facts = ["existing fact"];
    for (let i = 0; i < 8; i += 1) {
      await appendUserMessage(conversation, `user ${i}`);
      await appendAssistantMessage(conversation, `assistant ${i}`);
    }
    expect(conversation.summary).toBe("Existing summary.");
    expect(conversation.facts).toEqual(["existing fact"]);
  });

  it("a failing refresh never breaks the conversation", async () => {
    completeChatMock.mockRejectedValue(new Error("provider down"));
    const conversation = await createConversation();
    for (let i = 0; i < 8; i += 1) {
      await appendUserMessage(conversation, `user ${i}`);
      await appendAssistantMessage(conversation, `assistant ${i}`);
    }
    expect(conversation.messages).toHaveLength(16);
    const files = readdirSync(tempDir).filter((name) => name.endsWith(".json"));
    expect(files).toHaveLength(1);
  });
});
