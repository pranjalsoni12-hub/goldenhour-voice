import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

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
  plugins: [react(), aiOffStub()],
  server: { port: 3000, host: true },
  preview: { port: 3000, host: true },
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 900,
  },
});
