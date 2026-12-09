// Decorator-free surface for the `hub` CLI (import of the legacy collector): it runs straight from
// source, so nothing reachable from here may import Nest.
export { accountHealth, socialAccounts } from './schema.ts';
