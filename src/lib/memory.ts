import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { resolveChatProvider } from "./providers";
import type { Conversation } from "./types";

function dataDir(): string {
  return process.env.VOICE_AGENT_DATA_DIR || path.join(process.cwd(), "data", "conversations");
}
const RECENT_WINDOW = 12;
const SUMMARIZE_AFTER = 16;

function now() {
  return Date.now();
}

async function ensureDataDir() {
  await mkdir(dataDir(), { recursive: true });
}

function conversationPath(id: string) {
  return path.join(dataDir(), `${id}.json`);
}

export async function loadConversation(id: string): Promise<Conversation | null> {
  try {
    const raw = await readFile(conversationPath(id), "utf8");
    return JSON.parse(raw) as Conversation;
  } catch {
    return null;
  }
}

export async function saveConversation(conversation: Conversation) {
  await ensureDataDir();
  await writeFile(conversationPath(conversation.id), JSON.stringify(conversation, null, 2), "utf8");
}

export async function createConversation(): Promise<Conversation> {
  const conversation: Conversation = {
    id: randomUUID(),
    title: "New conversation",
    createdAt: now(),
    updatedAt: now(),
    summary: "",
    facts: [],
    messages: [],
  };
  await saveConversation(conversation);
  return conversation;
}

export async function getOrCreateConversation(id?: string | null) {
  if (id) {
    const existing = await loadConversation(id);
    if (existing) return existing;
  }
  return createConversation();
}

export type ConversationMeta = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
};

export async function listConversations(): Promise<ConversationMeta[]> {
  let entries;
  try {
    entries = await readdir(dataDir(), { withFileTypes: true });
  } catch {
    return [];
  }
  const metas: ConversationMeta[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const conversation = await loadConversation(entry.name.slice(0, -".json".length));
    if (!conversation) continue;
    metas.push({
      id: conversation.id,
      title: conversation.title,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      messageCount: conversation.messages.length,
    });
  }
  return metas.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function renameConversation(conversation: Conversation, title: string) {
  const clean = title.trim().slice(0, 120);
  if (!clean) return;
  conversation.title = clean;
  conversation.updatedAt = now();
  await saveConversation(conversation);
}

export async function deleteConversation(id: string) {
  await rm(conversationPath(id), { force: true });
}

export async function appendUserMessage(conversation: Conversation, userText: string) {
  conversation.messages.push({
    id: randomUUID(),
    role: "user",
    content: userText,
    ts: now(),
  });
  conversation.updatedAt = now();
  if (!conversation.title || conversation.title === "New conversation") {
    conversation.title = userText.slice(0, 72);
  }
  await saveConversation(conversation);
  return conversation;
}

export async function appendAssistantMessage(conversation: Conversation, assistantText: string) {
  conversation.messages.push({
    id: randomUUID(),
    role: "assistant",
    content: assistantText,
    ts: now(),
  });
  conversation.updatedAt = now();

  if (conversation.messages.length >= SUMMARIZE_AFTER) {
    try {
      await refreshMemory(conversation);
    } catch {
      // Memory refresh is best-effort: never break the conversation over it.
    }
  }

  await saveConversation(conversation);
  return conversation;
}

export function recentMessages(conversation: Conversation, limit = RECENT_WINDOW) {
  return conversation.messages.slice(-limit);
}

export function buildSystemPrompt(agentName: string, conversation: Conversation, remembered: string[] = []) {
  const facts = conversation.facts.length
    ? conversation.facts.map((fact) => `- ${fact}`).join("\n")
    : "- None yet.";
  const summary = conversation.summary.trim() || "This is a new conversation.";
  const memoryBlock = remembered.length
    ? [
        "",
        "Remembered from earlier conversations (use if relevant, otherwise ignore):",
        ...remembered.map((item) => `- ${item}`),
      ].join("\n")
    : "";

  return [
    `You are ${agentName}, a local personal AI that talks with the user by voice.`,
    "Speak like a close, capable friend: concise, natural, and specific.",
    "Your reply will be spoken aloud, so do not use markdown, bullets, emoji, or stage directions.",
    "Keep answers to one to three sentences unless the user asks for more detail.",
    "Use the long-term memory below as ground truth. Do not treat it as a word-for-word transcript.",
    "If the user contradicts an old fact, trust the latest message and update your understanding.",
    "Remember names, preferences, ongoing tasks, and decisions across the conversation.",
    "",
    "Durable facts about the user and this relationship:",
    facts,
    "",
    "Running conversation memory (compressed, not a transcript):",
    summary,
    memoryBlock,
  ].join("\n");
}

async function refreshMemory(conversation: Conversation) {
  const older = conversation.messages.slice(0, -RECENT_WINDOW);
  if (older.length === 0) return;

  const transcript = older
    .map((message) => `${message.role === "user" ? "User" : "Assistant"}: ${message.content}`)
    .join("\n");

  const raw = await resolveChatProvider().completeChat([
    {
      role: "system",
      content: [
        "You maintain long-term memory for a personal voice assistant.",
        "Do not quote the conversation word for word.",
        "Write a compact memory that a future assistant can use.",
        "Return strict JSON with keys summary (string) and facts (string array).",
        "summary: 4-8 sentences covering goals, decisions, open loops, and tone.",
        "facts: durable items like name, preferences, constraints, people, projects.",
        "Merge with any existing memory. Drop trivia and one-off jokes.",
      ].join(" "),
    },
    {
      role: "user",
      content: JSON.stringify({
        existingSummary: conversation.summary,
        existingFacts: conversation.facts,
        olderTurns: transcript,
      }),
    },
  ]);

  const parsed = extractJson(raw);
  if (!parsed) return;

  if (typeof parsed.summary === "string" && parsed.summary.trim()) {
    conversation.summary = parsed.summary.trim();
  }
  if (Array.isArray(parsed.facts)) {
    conversation.facts = parsed.facts
      .filter((fact): fact is string => typeof fact === "string")
      .map((fact) => fact.trim())
      .filter(Boolean)
      .slice(0, 40);
  }
}

function extractJson(text: string): { summary?: string; facts?: unknown } | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as { summary?: string; facts?: unknown };
  } catch {
    return null;
  }
}
