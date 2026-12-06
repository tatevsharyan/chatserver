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
    // Every API path the client calls. Pages use hash routes (#/…), so none
    // of these collide with the app's own URLs.
    proxy: {
      '/health': API,
      '/auth': API,
      '/me': API,
      '/chats': API,
      '/messages': API,
      '/rooms': API,
      '/invites': API,
      '/friends': API,
      '/friend-requests': API,
      '/bans': API,
      '/dms': API,
      '/files': API,
      '/sessions': API,
      '/ws': { target: API, ws: true },
    },
  },
});
