import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  addToIndex,
  cosineSimilarity,
  getIndexFile,
  removeConversationFromIndex,
  searchIndex,
  setIndexFileForTesting,
  type MemoryEntry,
} from "./memory-index";

let tempDir: string;

function entry(overrides: Partial<MemoryEntry>): MemoryEntry {
  return {
    id: "m1",
    convId: "c1",
    role: "user",
    text: "hello",
    ts: 1,
    vector: [1, 0, 0],
    ...overrides,
  };
}

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), "voice-agent-index-"));
  setIndexFileForTesting(path.join(tempDir, "index.json"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("memory index", () => {
  it("round-trips entries through the JSON file", async () => {
    await addToIndex(entry({ id: "a", text: "first" }));
    await addToIndex(entry({ id: "b", text: "second" }));
    const hits = await searchIndex([1, 0, 0], { topK: 10, minScore: 0 });
    expect(hits.map((hit) => hit.text)).toEqual(["first", "second"]);
  });

  it("replaces an entry with the same message id", async () => {
    await addToIndex(entry({ id: "a", text: "old" }));
    await addToIndex(entry({ id: "a", text: "new" }));
    const hits = await searchIndex([1, 0, 0], { topK: 10, minScore: 0 });
    expect(hits).toHaveLength(1);
    expect(hits[0].text).toBe("new");
  });

  it("removes all entries of a deleted conversation", async () => {
    await addToIndex(entry({ id: "a", convId: "c1" }));
    await addToIndex(entry({ id: "b", convId: "c2" }));
    await removeConversationFromIndex("c1");
    const hits = await searchIndex([1, 0, 0], { topK: 10, minScore: 0 });
    expect(hits.map((hit) => hit.convId)).toEqual(["c2"]);
  });

  it("finds the most similar entries above the score threshold", async () => {
    await addToIndex(entry({ id: "close", vector: [1, 0, 0], text: "hiking in the alps" }));
    await addToIndex(entry({ id: "far", vector: [0, 1, 0], text: "cooking pasta" }));
    const hits = await searchIndex([0.98, 0.02, 0], { topK: 3, minScore: 0.5 });
    expect(hits.map((hit) => hit.id)).toEqual(["close"]);
  });

  it("supports excluding a conversation and the most recent entries", async () => {
    await addToIndex(entry({ id: "a", convId: "c1", vector: [1, 0, 0] }));
    await addToIndex(entry({ id: "b", convId: "c2", vector: [1, 0, 0] }));
    await addToIndex(entry({ id: "c", convId: "c3", vector: [1, 0, 0] }));

    const excluded = await searchIndex([1, 0, 0], { topK: 10, minScore: 0, excludeConvId: "c2" });
    expect(excluded.map((hit) => hit.convId)).toEqual(["c1", "c3"]);

    const recent = await searchIndex([1, 0, 0], { topK: 10, minScore: 0, excludeRecent: 2 });
    expect(recent.map((hit) => hit.convId)).toEqual(["c1"]);
  });

  it("handles an empty or missing index", async () => {
    expect(await searchIndex([1, 0, 0])).toEqual([]);
    expect(getIndexFile()).toContain("index.json");
  });
});

describe("cosineSimilarity", () => {
  it("returns 1 for identical vectors and 0 for orthogonal ones", () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
  });

  it("handles mismatched or empty vectors", () => {
    expect(cosineSimilarity([], [])).toBe(0);
    expect(cosineSimilarity([1], [1, 2])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });
});
