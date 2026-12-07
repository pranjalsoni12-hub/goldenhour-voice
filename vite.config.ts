import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Dev server only: serve /vad/* (Silero model, worklet, onnxruntime WASM + its .mjs loader)
 * as raw static files. onnxruntime-web loads its .mjs with a runtime import(), which Vite's
 * dev transform would otherwise reject as a public-dir module. Production (nginx / preview)
 * already serves these files as plain static assets.
 */
function vadAssets(): Plugin {
  const types: Record<string, string> = {
    '.wasm': 'application/wasm',
    '.mjs': 'text/javascript',
    '.js': 'text/javascript',
    '.onnx': 'application/octet-stream',
  };
  const root = join(process.cwd(), 'public');
  return {
    name: 'goldenhour-vad-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split('?')[0] ?? '';
        if (!path.startsWith('/vad/')) return next();
        const file = normalize(join(root, path));
        if (!file.startsWith(join(root, 'vad')) || !existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader('content-type', types[extname(file)] ?? 'application/octet-stream');
        createReadStream(file).pipe(res);
      });
    },
  };
}

/**
 * The optional server layer (api/*.ts) only runs on Vercel. Locally - like
 * nginx in Docker - answer every availability probe with a clean JSON "off" so the
 * browser never sees a 404 and the app stays on deterministic replies + browser speech.
 */
/** Every optional server function; each has a GET {enabled} probe and a zero-key fallback. */
const OPTIONAL_APIS = ['/api/chat', '/api/tts', '/api/call/trigger', '/api/whatsapp/send', '/api/stt'];

function aiOffStub(): Plugin {
  const handler = (req: { url?: string }, res: { setHeader(k: string, v: string): void; end(b: string): void; statusCode: number }, next: () => void) => {
    const path = req.url?.split('?')[0] ?? '';
    if (!OPTIONAL_APIS.includes(path)) return next();
    res.statusCode = 200;
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'no-store');
    res.end('{"enabled":false}');
  };
  return {
    name: 'goldenhour-ai-off-stub',
    configureServer: (server) => void server.middlewares.use(handler),
    configurePreviewServer: (server) => void server.middlewares.use(handler),
  };
}

// Dev + preview both run on :3000 so local and Docker URLs match.
export default defineConfig({
  plugins: [react(), aiOffStub(), vadAssets()],
  server: { port: 3000, host: true },
  preview: { port: 3000, host: true },
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 900,
  },
});
