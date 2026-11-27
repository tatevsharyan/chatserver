import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const API = 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  build: {
    // Served by the Fastify app in production.
    outDir: fileURLToPath(new URL('../server/public', import.meta.url)),
    emptyOutDir: true,
  },
  server: {
    proxy: {
      '/health': API,
      '/auth': API,
      '/me': API,
      '/ws': { target: API, ws: true },
    },
  },
});
