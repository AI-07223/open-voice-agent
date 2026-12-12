/**
 * Offline evaluation of the memory-search ranking (cosine search over stored
 * vectors). It uses a deterministic hashed bag-of-words "embedder", so it
 * measures the retrieval/ranking code path and a fixed fixture, not the quality
 * of any real embedding model. Run with: npm run eval
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addToIndex, searchIndex, setIndexFileForTesting } from "./memory-index";

type Fixture = {
  facts: { id: string; text: string }[];
  queries: { q: string; expect: string }[];
};

const fixture: Fixture = JSON.parse(
  readFileSync(path.join(process.cwd(), "evaluation", "memory-recall.json"), "utf8"),
);

const DIM = 512;
const STOP = new Set("a an the is are am my i of in on to and or at do what when where which how does did it".split(" "));

function hash(word: string): number {
  let h = 2166136261;
  for (const ch of word) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return (h >>> 0) % DIM;
}

function embed(text: string): number[] {
  const v = new Array<number>(DIM).fill(0);
  for (const raw of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    if (STOP.has(raw)) continue;
    const stem = raw.replace(/(ing|ed|es|s)$/, "");
    v[hash(stem)] += 1;
  }
  return v;
}

let dir: string;
beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "voice-agent-eval-"));
  setIndexFileForTesting(path.join(dir, "index.json"));
  for (const f of fixture.facts) {
    await addToIndex({ id: f.id, convId: "eval", role: "user", text: f.text, ts: 1, vector: embed(f.text) });
  }
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("memory recall (offline fixture)", () => {
  it("finds the expected fact in the top 3 for at least 90% of queries", async () => {
    let hits = 0;
    const misses: string[] = [];
    for (const { q, expect: id } of fixture.queries) {
      const results = await searchIndex(embed(q), { topK: 3, minScore: 0 });
      if (results.some((r) => r.id === id)) hits++;
      else misses.push(`${q} -> expected ${id}, got ${results.map((r) => r.id).join(",")}`);
    }
    const recall = hits / fixture.queries.length;
    console.log(`recall@3 = ${(recall * 100).toFixed(0)}% (${hits}/${fixture.queries.length})`, misses);
    expect(recall).toBeGreaterThanOrEqual(0.9);
  });
});
