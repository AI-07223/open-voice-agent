import { NextRequest } from "next/server";

import { createConversation, listConversations, loadConversation } from "@/lib/memory";

export const dynamic = "force-dynamic";

/** GET ?id=… → full conversation (404 if missing); GET without id → list of past conversations. */
export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id");
  if (id) {
    const conversation = await loadConversation(id);
    if (!conversation) {
      return Response.json({ error: "Conversation not found." }, { status: 404 });
    }
    return Response.json(conversation);
  }
  return Response.json(await listConversations());
}

/** POST → create a new empty conversation. */
export async function POST() {
  const conversation = await createConversation();
  return Response.json(conversation, { status: 201 });
}
