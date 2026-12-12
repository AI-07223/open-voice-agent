import { NextRequest } from "next/server";

import { resolveTtsProvider } from "@/lib/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CACHE_ENTRIES = 96;

/** LRU cache keyed by normalized text so repeated phrases are instant. */
const cache = new Map<string, { data: Uint8Array<ArrayBuffer>; at: number }>();

function cacheGet(key: string): Uint8Array<ArrayBuffer> | null {
  const entry = cache.get(key);
  if (!entry) return null;
  entry.at = Date.now();
  return entry.data;
}

function cacheSet(key: string, data: Uint8Array<ArrayBuffer>) {
  cache.delete(key);
  cache.set(key, { data, at: Date.now() });
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function normalize(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

export async function POST(request: NextRequest) {
  let body: { text?: string };
  try {
    body = (await request.json()) as { text?: string };
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const text = normalize(body.text ?? "");
  if (!text) {
    return Response.json({ error: "Text is required." }, { status: 400 });
  }
  if (text.length > 2000) {
    return Response.json({ error: "Text is too long." }, { status: 400 });
  }

  const provider = resolveTtsProvider();
  if (!provider) {
    return Response.json(
      { error: "TTS is set to browser mode — the client should speak locally." },
      { status: 400 },
    );
  }

  const cached = cacheGet(text);
  if (cached) {
    return new Response(cached, {
      headers: { "Content-Type": "audio/wav", "Cache-Control": "private, max-age=3600" },
    });
  }

  try {
    const audio = await provider.synthesize(text);
    cacheSet(text, audio);
    return new Response(audio, {
      headers: { "Content-Type": "audio/wav", "Cache-Control": "private, max-age=3600" },
    });
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : "Speech synthesis failed.";
    return Response.json({ error }, { status: 502 });
  }
}
