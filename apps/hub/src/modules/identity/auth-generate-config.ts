// Config entry for `pnpm auth:generate` only (better-auth CLI reads an exported `auth`).
// The pool never connects: schema generation does not run queries. Not imported by the hub.
import pg from 'pg';
import { createAuth } from './auth.ts';

export const auth = createAuth(new pg.Pool({ connectionString: 'postgres://unused@localhost/unused' }), {
  secret: 'schema-generation-only-not-a-real-secret-0000',
  baseURL: 'http://localhost',
});
