import { NextRequest } from "next/server";

import { resolveSttProvider } from "@/lib/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const provider = resolveSttProvider();
  if (!provider) {
    return Response.json(
      { error: "Speech-to-text is disabled. Enable it in the settings to use voice input." },
      { status: 400 },
    );
  }

  let audio: Blob | null = null;
  let mimeType = "audio/webm";
  const contentType = request.headers.get("content-type") ?? "";

  if (contentType.startsWith("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("file");
    if (file instanceof File) {
      audio = file;
      mimeType = file.type || mimeType;
    }
  } else {
    // Raw audio body: the client sends the WAV bytes directly.
    const buffer = await request.arrayBuffer();
    if (buffer.byteLength === 0) {
      return Response.json({ error: "No audio received." }, { status: 400 });
    }
    audio = new Blob([buffer], { type: "audio/wav" });
    mimeType = "audio/wav";
  }

  if (!audio) {
    return Response.json({ error: "No audio file found in the request." }, { status: 400 });
  }

  try {
    const text = await provider.transcribe(audio, mimeType);
    if (!text) {
      return Response.json({ error: "The transcription came back empty." }, { status: 502 });
    }
    return Response.json({ text });
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : "Transcription failed.";
    return Response.json({ error }, { status: 502 });
  }
}
