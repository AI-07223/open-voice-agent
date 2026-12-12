import { describe, expect, it } from "vitest";

import { readChatStream, type ChatEvent } from "./chat";

function streamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

async function collectEvents(chunks: string[]): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  for await (const event of readChatStream(streamResponse(chunks))) events.push(event);
  return events;
}

describe("readChatStream", () => {
  it("parses meta, delta, and done events split across chunks", async () => {
    const events = await collectEvents([
      `data: {"type":"meta","conversationId":"c1","agentName":"Atlas","model":"m1"}\n\n`,
      `data: {"type":"delta","text":"Hel"}\n`,
      `data: {"type":"delta","text":"lo"}\n\n`,
      `data: {"type":"done","reply":"Hello","conversationId":"c1","summary":"s","facts":["f"]}\n\n`,
    ]);
    expect(events).toEqual([
      { type: "meta", conversationId: "c1", agentName: "Atlas", model: "m1" },
      { type: "delta", text: "Hel" },
      { type: "delta", text: "lo" },
      { type: "done", reply: "Hello", conversationId: "c1", summary: "s", facts: ["f"] },
    ]);
  });

  it("ignores non-data lines and empty payloads", async () => {
    const events = await collectEvents(["ping\n\n", ": keep-alive\n\n", "data:\n\n", "data: \n\n"]);
    expect(events).toEqual([]);
  });

  it("reports error events", async () => {
    const events = await collectEvents([`data: {"type":"error","error":"boom"}\n\n`]);
    expect(events).toEqual([{ type: "error", error: "boom" }]);
  });

  it("throws when the response has no body", async () => {
    await expect(readChatStream(new Response(null, { status: 204 })).next()).rejects.toThrow();
  });
});
