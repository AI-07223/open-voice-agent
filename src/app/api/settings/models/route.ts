import { NextRequest } from "next/server";

import { getConfig } from "@/lib/config";
import { createChatProvider } from "@/lib/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Model lists for a capability's provider, used to populate the settings pickers. */
export async function GET(request: NextRequest) {
  const cap = request.nextUrl.searchParams.get("cap") ?? "llm";
  const config = getConfig();
  const capability = cap === "embed" ? config.embed : cap === "stt" ? config.stt : config.llm;
  if (capability.provider === "none") {
    return Response.json({ ok: false, error: "This capability is disabled." }, { status: 400 });
  }
  try {
    const provider =
      cap === "llm"
        ? createChatProvider(capability)
        : createChatProvider({ ...capability, provider: "openai-compatible" });
    const models = await provider.listModels();
    return Response.json({ ok: true, models });
  } catch (cause) {
    return Response.json(
      { ok: false, error: cause instanceof Error ? cause.message : "Failed to list models." },
      { status: 502 },
    );
  }
}
