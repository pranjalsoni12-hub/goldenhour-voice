import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev + preview both run on :3000 so local and Docker URLs match.
export default defineConfig({
  plugins: [react()],
  server: { port: 3000, host: true },
  preview: { port: 3000, host: true },
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 900,
  },
});
