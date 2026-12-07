// Copies the Silero VAD model, its AudioWorklet and the onnxruntime-web WASM runtime
// into public/vad/ so they are served locally (Vite dev, vite preview, Docker/nginx)
// with no CDN. Runs automatically before `npm run dev` and `npm run build`.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'vad');
const files = [
  ['node_modules/@ricky0123/vad-web/dist/silero_vad_v5.onnx', 'silero_vad_v5.onnx'],
  ['node_modules/@ricky0123/vad-web/dist/vad.worklet.bundle.min.js', 'vad.worklet.bundle.min.js'],
  ['node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.wasm'],
  ['node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.mjs'],
];

mkdirSync(out, { recursive: true });
let copied = 0;
for (const [from, to] of files) {
  const src = join(root, from);
  if (!existsSync(src)) {
    // Never fail the build: without these files the app simply runs without the neural VAD.
    console.warn(`[vad] missing ${from} - neural VAD will fall back to plain recognition`);
    continue;
  }
  copyFileSync(src, join(out, to));
  copied += 1;
}
console.log(`[vad] ${copied}/${files.length} assets in public/vad/`);
