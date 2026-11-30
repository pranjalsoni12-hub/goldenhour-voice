import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The optional AI layer (api/chat.ts, api/tts.ts) only runs on Vercel. Locally - like
 * nginx in Docker - answer both availability probes with a clean JSON "off" so the
 * browser never sees a 404 and the app stays on deterministic replies + browser speech.
 */
function aiOffStub(): Plugin {
  const handler = (req: { url?: string }, res: { setHeader(k: string, v: string): void; end(b: string): void; statusCode: number }, next: () => void) => {
    const path = req.url?.split('?')[0];
    if (path !== '/api/chat' && path !== '/api/tts') return next();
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
