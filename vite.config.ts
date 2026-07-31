import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * GitHub Pages serves this project from /<repo>/, not the domain root, so a
 * build with the default base emits absolute /assets/... URLs that 404 there
 * and render a blank page. The deploy workflow passes VITE_BASE derived from
 * the repository name, so a repo rename cannot silently break it. Local dev
 * and any root-hosted deploy fall back to '/'.
 */
export default defineConfig({
  plugins: [react()],
  base: process.env.VITE_BASE ?? '/',
  server: { port: 5178 },
});
