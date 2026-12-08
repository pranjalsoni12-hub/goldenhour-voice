import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');

/** The Silero model, onnxruntime WASM and its loader must carry real MIME types on every host. */
describe('VAD asset MIME types', () => {
  it('nginx (Docker) maps onnx, wasm and mjs inside /vad/', () => {
    const vad = /location \/vad\/ \{([\s\S]*?)\n {4}\}/.exec(read('nginx.conf'))?.[1] ?? '';
    expect(vad).toMatch(/application\/octet-stream\s+onnx;/);
    expect(vad).toMatch(/application\/wasm\s+wasm;/);
    expect(vad).toMatch(/text\/javascript\s+js mjs;/);
  });

  it('Vercel declares the same Content-Type headers', () => {
    const headers = (JSON.parse(read('vercel.json')).headers ?? []) as Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
    const typeFor = (ext: string) => headers.find((h) => h.source === `/vad/(.*)\\.${ext}`)?.headers.find((h) => h.key === 'Content-Type')?.value;
    expect(typeFor('onnx')).toBe('application/octet-stream');
    expect(typeFor('wasm')).toBe('application/wasm');
    expect(typeFor('mjs')).toBe('text/javascript');
  });

  it('vite dev + preview set the type for /vad/* (preview has none for .onnx)', () => {
    const cfg = read('vite.config.ts');
    expect(cfg).toContain("'.onnx': 'application/octet-stream'");
    expect(cfg).toMatch(/configurePreviewServer\(server\) \{\s*server\.middlewares\.use/);
  });
});
