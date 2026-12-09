// `.mjs` so it is never mistaken for a command file.
import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { include: ['test/**/*.test.js'], testTimeout: 30_000 } });
