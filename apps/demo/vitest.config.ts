import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, '../web/src') } },
  test: {
    environment: 'jsdom',
    // Next's build writes basePath into every link; its Link component reads it from here.
    env: { __NEXT_ROUTER_BASEPATH: '/demo' },
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['../web/src/test/setup.ts'],
  },
});
