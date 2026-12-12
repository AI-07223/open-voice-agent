/**
 * Client-side mic capture with Silero VAD (self-hosted from /vad, no CDN).
 * Detects utterance boundaries and hands 16 kHz Float32 audio to the caller.
 */

import { MicVAD, utils } from "@ricky0123/vad-web";

export type MicCallbacks = {
  /** Speech onset detected (e.g. used to re-arm the barge-in window). */
  onSpeechStart?: () => void;
  /** A complete utterance (16 kHz mono Float32 samples, -1..1). */
  onUtterance: (audio: Float32Array) => void;
};

let vad: MicVAD | null = null;

function assetPath(prefix: string) {
  return `${prefix.replace(/\/$/, "")}/`;
}

/** Starts continuous listening. Safe to call repeatedly; errors if permission denied. */
export async function startMic(callbacks: MicCallbacks): Promise<void> {
  if (vad) return;
  const base = assetPath("/vad");
  vad = await MicVAD.new({
    model: "v5",
    baseAssetPath: base,
    onnxWASMBasePath: base,
    onSpeechStart: () => callbacks.onSpeechStart?.(),
    onSpeechEnd: (audio: Float32Array) => callbacks.onUtterance(audio),
    onVADMisfire: () => undefined,
    startOnLoad: true,
  });
}

export async function stopMic(): Promise<void> {
  if (!vad) return;
  const current = vad;
  vad = null;
  await current.destroy().catch(() => undefined);
}

export function isMicRunning(): boolean {
  return vad !== null;
}

/** Pause VAD frame processing (mic keeps capturing; events stop). */
export async function pauseMic(): Promise<void> {
  await vad?.pause().catch(() => undefined);
}

/** Resume VAD frame processing. */
export async function resumeMic(): Promise<void> {
  await vad?.start().catch(() => undefined);
}

/** Encode Float32 16 kHz samples as a 16-bit WAV Blob for /api/stt. */
export function utteranceToWavBlob(audio: Float32Array): Blob {
  const wav = utils.encodeWAV(audio, 1, 16000, 1, 16);
  return new Blob([wav], { type: "audio/wav" });
}
