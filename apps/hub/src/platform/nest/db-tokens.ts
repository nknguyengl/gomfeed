/**
 * DI tokens for direct database access. Kept apart from `tokens.ts` so the boundary rules can
 * forbid controllers from reaching a pool or `withTenant` (they use `TenantTx` instead).
 */
/** hub_app pool serving HTTP requests (DB_POOL_MAX). */
export const APP_POOL = Symbol('APP_POOL');
/** hub_app pool serving pg-boss handlers (DB_WORKER_POOL_MAX). */
export const WORKER_POOL = Symbol('WORKER_POOL');
export const TENANT_DB = Symbol('TENANT_DB');
