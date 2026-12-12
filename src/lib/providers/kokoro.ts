/**
 * Local neural TTS via Kokoro-82M (kokoro-js + onnxruntime-node).
 *
 * The model downloads from Hugging Face on first use (~330 MB) and is then
 * cached by transformers.js, so subsequent runs are fully offline.
 */

import type { KokoroTTS } from "kokoro-js";

import type { TtsConfig } from "@/lib/config";
import type { TtsProvider } from "./types";

const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";

let instancePromise: Promise<KokoroTTS> | null = null;

function getInstance(): Promise<KokoroTTS> {
  if (!instancePromise) {
    // Loaded lazily: kokoro-js pulls in a native onnxruntime binding that should
    // only be required when speech is actually synthesized.
    instancePromise = import("kokoro-js").then(({ KokoroTTS }) => KokoroTTS.from_pretrained(MODEL_ID, {
      // q4f16: 4-bit weights with fp16 compute — the fastest CPU dtype for voice.
      dtype: "q4f16",
      device: "cpu",
      progress_callback: (progress) => {
        if (progress.status === "progress") {
          const percent = Math.round(progress.progress * 100);
          console.log(`[kokoro] loading model… ${percent}%`);
        } else if (progress.status === "done") {
          console.log("[kokoro] model ready.");
        }
      },
    })).catch((cause) => {
      instancePromise = null; // allow retry on next request
      throw cause;
    });
  }
  return instancePromise;
}

/** Encode Float32 PCM samples as a 16-bit mono WAV file. */
export function wavEncode(samples: Float32Array, sampleRate: number): Uint8Array<ArrayBuffer> {
  const bytesPerSample = 2;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeString = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true); // bit depth
  writeString(36, "data");
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * bytesPerSample, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  return new Uint8Array(buffer);
}

export class KokoroTtsProvider implements TtsProvider {
  readonly kind = "kokoro" as const;

  constructor(private config: TtsConfig) {}

  async synthesize(text: string): Promise<Uint8Array<ArrayBuffer>> {
    const tts = await getInstance();
    const result = await tts.generate(text, {
      voice: this.config.voice as Parameters<KokoroTTS["generate"]>[1] extends { voice?: infer V } ? V : never,
      speed: 1,
    });
    return wavEncode(result.audio, result.sampling_rate);
  }
}
