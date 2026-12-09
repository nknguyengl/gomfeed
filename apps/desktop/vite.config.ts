import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const ui = fileURLToPath(new URL('./ui', import.meta.url));

// The wizard window's page. Tauri serves `dist/` in a build and this dev server under `tauri dev`.
export default defineConfig({
  root: ui,
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': `${ui}/src` } },
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: { outDir: fileURLToPath(new URL('./dist', import.meta.url)), emptyOutDir: true, target: 'es2022' },
});
