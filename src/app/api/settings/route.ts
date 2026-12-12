import { NextRequest } from "next/server";

import { getConfig, sanitizeConfig, updateConfigFile } from "@/lib/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Sanitized config (no API keys) for the settings UI. */
export async function GET() {
  return Response.json(sanitizeConfig(getConfig()));
}

/** Merge a partial config into data/config.json; env vars remain the fallback. */
export async function PUT(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "Settings must be a JSON object." }, { status: 400 });
  }

  const patch = body as Record<string, unknown>;
  const allowed = new Set(["agentName", "llm", "embed", "stt", "tts"]);
  for (const key of Object.keys(patch)) {
    if (!allowed.has(key)) {
      return Response.json({ error: `Unknown setting: ${key}` }, { status: 400 });
    }
  }

  updateConfigFile(patch);
  return Response.json(sanitizeConfig(getConfig()));
}
