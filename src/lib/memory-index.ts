/**
 * Cross-conversation memory index: message vectors + cosine search.
 *
 * Every user/assistant turn is embedded (via the configured EmbeddingProvider)
 * and appended here fire-and-forget. At chat time the user's latest message is
 * embedded and matched against everything said before — including in *other*
 * conversations — so the agent remembers meaning, not just the current thread.
 *
 * Storage is a single JSON file (a few thousand 768-dim vectors is fine for
 * in-memory cosine search); node:sqlite is the documented scale-up path.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export type MemoryEntry = {
  /** The message id this vector belongs to. */
  id: string;
  convId: string;
  role: "user" | "assistant";
  text: string;
  ts: number;
  vector: number[];
};

let indexFile = process.env.VOICE_AGENT_INDEX_FILE || path.join(process.cwd(), "data", "memory", "index.json");

/** Tests redirect the index to a temp file. */
export function setIndexFileForTesting(file: string): void {
  indexFile = file;
  cache = null;
  writeChain = Promise.resolve();
}

export function getIndexFile(): string {
  return indexFile;
}

const MAX_ENTRIES = 5000;

async function loadIndex(): Promise<MemoryEntry[]> {
  try {
    const raw = await readFile(indexFile, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as MemoryEntry[]) : [];
  } catch {
    return [];
  }
}

async function saveIndex(entries: MemoryEntry[]): Promise<void> {
  await mkdir(path.dirname(indexFile), { recursive: true });
  const trimmed = entries.slice(-MAX_ENTRIES);
  await writeFile(indexFile, JSON.stringify(trimmed), "utf8");
}

/** In-memory view of the index; lazily loaded, kept consistent with the file. */
let cache: MemoryEntry[] | null = null;

/** All mutations serialize through this chain so concurrent writes never race. */
let writeChain: Promise<void> = Promise.resolve();

async function getEntries(): Promise<MemoryEntry[]> {
  if (!cache) cache = await loadIndex();
  return cache;
}

function mutate(mutator: (entries: MemoryEntry[]) => MemoryEntry[]): Promise<void> {
  writeChain = writeChain.then(async () => {
    const entries = await getEntries();
    cache = mutator(entries);
    await saveIndex(cache);
  });
  return writeChain;
}

/** Append (or replace, by message id) one entry. Serialized against other mutations. */
export function addToIndex(entry: MemoryEntry): Promise<void> {
  return mutate((entries) => [...entries.filter((item) => item.id !== entry.id), entry]);
}

/** Drop every entry belonging to a deleted conversation. */
export function removeConversationFromIndex(convId: string): Promise<void> {
  return mutate((entries) => entries.filter((item) => item.convId !== convId));
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

export type SearchOptions = {
  topK?: number;
  /** Minimum cosine similarity (0..1). */
  minScore?: number;
  /** Exclude one conversation (e.g. the current one's older turns). */
  excludeConvId?: string;
  /** Exclude the most recent N entries (e.g. the current thread's window). */
  excludeRecent?: number;
};

export async function searchIndex(query: number[], opts: SearchOptions = {}): Promise<MemoryEntry[]> {
  const { topK = 3, minScore = 0.3, excludeConvId, excludeRecent = 0 } = opts;
  let candidates = await getEntries();
  if (excludeRecent > 0) candidates = candidates.slice(0, -excludeRecent); // entries are append-ordered
  if (excludeConvId) candidates = candidates.filter((item) => item.convId !== excludeConvId);
  const scored = candidates
    .map((entry) => ({ entry, score: cosineSimilarity(query, entry.vector) }))
    .filter((match) => match.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
  return scored.map((match) => match.entry);
}
