import { defineConfig } from 'drizzle-kit';

// Generation only (`pnpm db:generate`); migrations are applied by `hub migrate`, never by drizzle-kit.
export default defineConfig({
  dialect: 'postgresql',
  schema: ['./src/platform/db/platform-schema.ts', './src/modules/*/schema.ts'],
  out: './drizzle',
});
