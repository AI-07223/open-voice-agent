import { describe, expect, it } from "vitest";

import { isLikelyEcho, normalizeText, splitSentences, wordCount } from "./text";

describe("normalizeText", () => {
  it("collapses whitespace and trims", () => {
    expect(normalizeText("  hello   world \n there ")).toBe("hello world there");
  });
});

describe("wordCount", () => {
  it("counts words in normalized text", () => {
    expect(wordCount("one two three")).toBe(3);
    expect(wordCount("  spaced   out ")).toBe(2);
    expect(wordCount("")).toBe(0);
  });
});

describe("isLikelyEcho", () => {
  it("flags the agent's own speech picked up by the mic", () => {
    expect(isLikelyEcho("hello there", "Hello there, how can I help?")).toBe(true);
    expect(isLikelyEcho("how can i help you", "How can I help you today?")).toBe(true);
  });

  it("does not flag genuine user speech", () => {
    expect(isLikelyEcho("tell me about the weather", "I can help you with many things.")).toBe(false);
    expect(isLikelyEcho("", "Anything")).toBe(false);
    expect(isLikelyEcho("stop", "")).toBe(false);
  });
});

describe("splitSentences", () => {
  it("splits on sentence boundaries and keeps the trailing fragment", () => {
    const { ready, rest } = splitSentences("First sentence. Second one! Third? Still going");
    expect(ready).toEqual(["First sentence.", "Second one!", "Third?"]);
    expect(rest).toBe("Still going");
  });

  it("returns no ready parts when there is no boundary", () => {
    expect(splitSentences("no boundary yet")).toEqual({ ready: [], rest: "no boundary yet" });
  });

  it("handles empty input", () => {
    expect(splitSentences("")).toEqual({ ready: [], rest: "" });
  });
});
