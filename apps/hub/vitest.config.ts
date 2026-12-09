import { defineConfig } from 'vitest/config';

// Root options (decorator transform, reflect-metadata) apply to every project through
// `extends: true`; without it Nest DI breaks only in the project that misses them.
// `unit` needs nothing but Node and runs in the root `pnpm test`.
// `db` starts postgres:18 through testcontainers (Docker required) and runs via `pnpm test:db`.
export default defineConfig({
  oxc: { decorator: { legacy: true, emitDecoratorMetadata: true } },
  test: {
    setupFiles: ['reflect-metadata'],
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['test/unit/**/*.test.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'db',
          include: ['test/db/**/*.test.ts'],
          globalSetup: ['./test/db/global-setup.ts'],
          testTimeout: 60_000,
          hookTimeout: 180_000,
          fileParallelism: false,
        },
      },
    ],
  },
});
