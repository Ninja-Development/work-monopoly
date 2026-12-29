import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { demoGames } from './demo/demoGames';

// The engine sends no CORS headers, so the page reaches it through the dev/preview server's proxy.
// ENGINE_URL says where the engine is (default: a local one on port 3000). /demo (see demo/demoGames.ts) starts a game of four bots.
const engine = process.env.ENGINE_URL ?? 'http://localhost:3000';
const proxy = { '/api': { target: engine, changeOrigin: true } };

export default defineConfig({
  plugins: [react(), demoGames(engine)],
  server: { proxy },
  preview: { proxy },
});
