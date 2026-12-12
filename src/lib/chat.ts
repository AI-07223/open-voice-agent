/** Client-side parser for the chat route's SSE event stream. */

export type ChatEvent =
  | { type: "meta"; conversationId: string; agentName: string; model?: string }
  | { type: "delta"; text: string }
  | { type: "done"; reply: string; conversationId: string; summary: string; facts: string[] }
  | { type: "error"; error: string };

export async function* readChatStream(response: Response): AsyncGenerator<ChatEvent> {
  if (!response.body) throw new Error("No response stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload) continue;
      yield JSON.parse(payload) as ChatEvent;
    }
  }
}
