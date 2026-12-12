import { NextRequest } from "next/server";

import { addToIndex, searchIndex } from "@/lib/memory-index";
import {
  appendAssistantMessage,
  appendUserMessage,
  buildSystemPrompt,
  getOrCreateConversation,
  recentMessages,
} from "@/lib/memory";
import { getAgentName, resolveChatProvider, resolveEmbeddingProvider } from "@/lib/providers";
import type { ProviderMessage } from "@/lib/providers/types";
import type { Conversation } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ChatBody = {
  conversationId?: string;
  message?: string;
};

function normalize(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

/** Embed one text and index the latest message of the conversation under it. Fire-and-forget. */
function rememberTurn(conversation: Conversation, text: string) {
  const attempt = (withRetry: boolean) => {
    try {
      const embed = resolveEmbeddingProvider();
      if (!embed) return;
      const message = conversation.messages.at(-1);
      if (!message) return;
      void embed
        .embed([text])
        .then(([vector]) => {
          if (!vector?.length) {
            // Retry once: the first embed of a session can fail while the model cold-starts.
            if (withRetry) setTimeout(() => attempt(false), 2000);
            return;
          }
          return addToIndex({
            id: message.id,
            convId: conversation.id,
            role: message.role,
            text,
            ts: message.ts,
            vector,
          });
        })
        .catch(() => {
          if (withRetry) setTimeout(() => attempt(false), 2000);
        });
    } catch {
      // Retrieval/indexing is best-effort; never fail the chat over it.
    }
  };
  attempt(true);
}

/** Retrieve the most relevant older turns across all conversations. */
async function retrieveMemory(message: string, conversationId: string): Promise<string[]> {
  try {
    const embed = resolveEmbeddingProvider();
    if (!embed) return [];
    const [queryVector] = await embed.embed([message]);
    if (!queryVector?.length) return [];
    const hits = await searchIndex(queryVector, {
      topK: 3,
      minScore: 0.3,
      excludeConvId: conversationId,
    });
    return hits.map((hit) => {
      const date = new Date(hit.ts).toLocaleDateString();
      const who = hit.role === "user" ? "You said" : "You were told";
      return `${who} (${date}): "${hit.text}"`;
    });
  } catch {
    return [];
  }
}

export async function POST(request: NextRequest) {
  let body: ChatBody;
  try {
    body = (await request.json()) as ChatBody;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const message = normalize(body.message ?? "");
  if (!message) {
    return Response.json({ error: "Message is required." }, { status: 400 });
  }

  try {
    const conversation = await getOrCreateConversation(body.conversationId);
    const provider = resolveChatProvider();
    const agentName = getAgentName();
    const model = await provider.resolveModel();
    const remembered = await retrieveMemory(message, conversation.id);

    const lmMessages: ProviderMessage[] = [
      { role: "system", content: buildSystemPrompt(agentName, conversation, remembered) },
      ...recentMessages(conversation).map((item) => ({
        role: item.role,
        content: item.content,
      })),
      { role: "user", content: message },
    ];
    await appendUserMessage(conversation, message);
    rememberTurn(conversation, message);

    const stream = await provider.streamChat(lmMessages);
    const encoder = new TextEncoder();

    const responseStream = new ReadableStream({
      async start(controller) {
        const send = (payload: unknown) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        };

        send({ type: "meta", conversationId: conversation.id, agentName, model });

        let reply = "";
        try {
          for await (const delta of stream) {
            reply += delta;
            send({ type: "delta", text: delta });
          }

          reply = normalize(reply);
          if (!reply) {
            send({ type: "error", error: "The model returned an empty reply." });
          } else {
            await appendAssistantMessage(conversation, reply);
            rememberTurn(conversation, reply);
            send({
              type: "done",
              reply,
              conversationId: conversation.id,
              summary: conversation.summary,
              facts: conversation.facts,
            });
          }
        } catch (cause) {
          const error = cause instanceof Error ? cause.message : "Chat stream failed.";
          send({ type: "error", error });
        } finally {
          controller.close();
        }
      },
    });

    return new Response(responseStream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : "Unable to reach the model provider.";
    return Response.json({ error }, { status: 502 });
  }
}
