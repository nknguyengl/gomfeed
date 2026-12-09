import { sql } from 'drizzle-orm';
import { pgPolicy } from 'drizzle-orm/pg-core';
import { hubApp } from './tenant-policy.ts';

/**
 * The pool frame: the transaction-local `app.pool` that only `withPool` sets, and no tenant set in
 * the same transaction, so pool rows and tenant rows are never visible together. Shared by the pool
 * tables' policy and the `lookup` functions the pool collector and classifier read live feeds from.
 */
export const inPoolFrame = sql`(select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null)`;

/**
 * The one policy of every pool table: hub_app reads and writes pool rows only inside a pool frame.
 * Pair it with `.enableRLS()`; FORCE RLS is added by a custom migration.
 */
export const poolPolicy = () =>
  pgPolicy('pool_frame', {
    as: 'permissive',
    for: 'all',
    to: hubApp,
    using: inPoolFrame,
    withCheck: inPoolFrame,
  });
