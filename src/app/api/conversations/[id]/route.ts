import { NextRequest } from "next/server";

import { deleteConversation, loadConversation, renameConversation, saveConversation } from "@/lib/memory";
import { removeConversationFromIndex } from "@/lib/memory-index";

export const dynamic = "force-dynamic";

type RouteCtx = { params: Promise<{ id: string }> };

/** DELETE /api/conversations/[id] — also drops the conversation's memory index entries. */
export async function DELETE(_request: NextRequest, ctx: RouteCtx) {
  const { id } = await ctx.params;
  const conversation = await loadConversation(id);
  if (!conversation) {
    return Response.json({ error: "Conversation not found." }, { status: 404 });
  }
  await deleteConversation(id);
  await removeConversationFromIndex(id);
  return Response.json({ ok: true });
}

/** PATCH /api/conversations/[id] → rename (body: { title }) and/or replace facts (body: { facts }) */
export async function PATCH(request: NextRequest, ctx: RouteCtx) {
  const { id } = await ctx.params;
  const conversation = await loadConversation(id);
  if (!conversation) {
    return Response.json({ error: "Conversation not found." }, { status: 404 });
  }
  let body: { title?: string; facts?: string[] };
  try {
    body = (await request.json()) as { title?: string; facts?: string[] };
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (body.title !== undefined) {
    await renameConversation(conversation, body.title);
  }
  if (Array.isArray(body.facts)) {
    conversation.facts = body.facts.filter((fact) => typeof fact === "string" && fact.trim()).slice(0, 40);
    conversation.updatedAt = Date.now();
    await saveConversation(conversation);
  }
  return Response.json(conversation);
}
