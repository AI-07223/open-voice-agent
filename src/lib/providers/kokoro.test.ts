import { describe, expect, it, vi } from "vitest";

// kokoro-js loads a native onnxruntime binding that is not needed by these unit
// tests (they only exercise wavEncode), so keep it out of the test process.
vi.mock("kokoro-js", () => ({ KokoroTTS: {} }));

import { wavEncode } from "./kokoro";


describe("wavEncode", () => {
  it("produces a valid 16-bit mono WAV header and samples", () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
    const wav = wavEncode(samples, 24000);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);

    expect(new TextDecoder().decode(wav.slice(0, 4))).toBe("RIFF");
    expect(new TextDecoder().decode(wav.slice(8, 12))).toBe("WAVE");
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(24000);
    expect(view.getUint16(34, true)).toBe(16); // bit depth
    expect(view.getUint32(40, true)).toBe(samples.length * 2);

    // First sample (0) → 0; second (0.5) → ~16384
    expect(view.getInt16(44, true)).toBe(0);
    expect(Math.abs(view.getInt16(46, true) - 16384)).toBeLessThanOrEqual(1);
    expect(Math.abs(view.getInt16(48, true) + 16384)).toBeLessThanOrEqual(1);
    expect(view.getInt16(50, true)).toBe(32767);
    expect(view.getInt16(52, true)).toBe(-32768);
  });

  it("clamps out-of-range samples", () => {
    const wav = wavEncode(new Float32Array([2, -2]), 16000);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(view.getInt16(44, true)).toBe(32767);
    expect(view.getInt16(46, true)).toBe(-32768);
  });
});

describe("TtsProvider resolution", () => {
  it("returns null for browser TTS mode", async () => {
    const { resolveTtsProvider } = await import("./index");
    vi.stubEnv("TTS_PROVIDER", "browser");
    // getConfig reads env at call time; ensure no config file exists in cwd
    expect(resolveTtsProvider()).toBeNull();
    vi.unstubAllEnvs();
  });
});
