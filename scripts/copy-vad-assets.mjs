/**
 * Copies the Silero VAD web assets from node_modules into public/vad so the
 * voice agent never depends on a CDN (local-first).
 *
 * Runs automatically via the `postinstall` npm hook.
 */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "public", "vad");

const sources = [
  ["node_modules/@ricky0123/vad-web/dist/silero_vad_legacy.onnx", "silero_vad_legacy.onnx"],
  ["node_modules/@ricky0123/vad-web/dist/silero_vad_v5.onnx", "silero_vad_v5.onnx"],
  ["node_modules/@ricky0123/vad-web/dist/vad.worklet.bundle.min.js", "vad.worklet.bundle.min.js"],
  ["node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.wasm"],
  ["node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm", "ort-wasm-simd-threaded.jsep.wasm"],
];

mkdirSync(outDir, { recursive: true });

for (const [relative, name] of sources) {
  const from = path.join(root, relative);
  const to = path.join(outDir, name);
  if (existsSync(from)) {
    copyFileSync(from, to);
    console.log(`vad asset: ${name}`);
  } else {
    console.warn(`vad asset MISSING (${relative}) — run npm install first`);
  }
}
