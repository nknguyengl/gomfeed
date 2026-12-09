import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

/**
 * Catalog meta-tests: invariants that every future migration must keep. A new table with
 * `workspace_id` fails here until it has ENABLE + FORCE RLS and a policy for hub_app.
 */

const EXCLUDED_SCHEMAS = ['pg_catalog', 'information_schema', 'pgboss', 'drizzle'];

/** Tables without workspace_id, each with a reason; better-auth owns the identity tables. */
const NON_TENANT_TABLES = new Set([
  'public.user', // global identity
  'public.session', // per user; active_organization_id is validated by middleware
  'public.account', // per user
  'public.verification', // short-lived tokens
  'public.organization', // the workspace itself
  'public.member', // membership resolves the tenant, so it cannot be scoped by it
  'public.invitation', // accepted before the invitee is a member
  'public.industries', // the shared catalog: RLS shows a workspace the approved rows and its own proposals
  'public.industry_sources', // the sources per industry, kept by system admins: RLS with no policy, closed to workspaces
  // The industry pool: hub-owned copies of public catalog reads, open to hub_app only inside a pool frame.
  'public.pool_feeds',
  'public.pool_items',
  'public.pool_item_feeds',
  'public.pool_item_labels',
  'public.pool_llm_calls',
  'public.youtube_search_days', // the day's YouTube searches, counted for the whole hub
  'public.tiktok_search_days', // the day's TikTok searches, counted for the whole hub
  // Facebook group discovery: hub-wide candidates, their scores and searches, also pool-frame only.
  'public.group_candidates',
  'public.group_candidate_scores',
  'public.group_searches',
  'public.group_discovery_industries',
  // Threshold alerts of the signal room: RLS with no policy, revoked from hub_app.
  'public.signal_alerts',
]);

/**
 * Tables that name a workspace but are closed to hub_app entirely: RLS with no policy and no grant.
 * The signal log is written only through signals.emit and read only by system admins.
 */
const CLOSED_TENANT_TABLES = new Set(['public.signal_events']);

let su: pg.Client;

beforeAll(async () => {
  su = new pg.Client({ connectionString: inject('superUrl') });
  await su.connect();
});

afterAll(async () => {
  await su?.end();
});

describe('catalog invariants', () => {
  it('every table with workspace_id has ENABLE + FORCE RLS and a hub_app policy on workspace_id', async () => {
    const { rows } = await su.query<{ name: string; rls: boolean; force: boolean; policies: number }>(
      `select n.nspname || '.' || c.relname as name, c.relrowsecurity as rls, c.relforcerowsecurity as force,
              (select count(*)::int from pg_policy p
                 where p.polrelid = c.oid
                   and 'hub_app'::regrole = any (p.polroles)
                   and pg_get_expr(p.polqual, p.polrelid) like '%workspace_id%'
                   and pg_get_expr(p.polwithcheck, p.polrelid) like '%app.workspace_id%') as policies
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r', 'p')
          and n.nspname <> all ($1)
          and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'workspace_id' and not a.attisdropped)
        order by 1`,
      [EXCLUDED_SCHEMAS],
    );
    expect(rows.length).toBeGreaterThanOrEqual(5);
    const bad = rows.filter((row) => !row.rls || !row.force || (row.policies < 1 && !CLOSED_TENANT_TABLES.has(row.name)));
    expect(bad).toEqual([]);
  });

  it('a workspace table closed to hub_app has RLS, no policy and no grant to hub_app', async () => {
    const { rows } = await su.query<{ name: string; rls: boolean; force: boolean; policies: number; granted: boolean }>(
      `select n.nspname || '.' || c.relname as name, c.relrowsecurity as rls, c.relforcerowsecurity as force,
              (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies,
              has_table_privilege('hub_app', c.oid, 'select, insert, update, delete') as granted
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname || '.' || c.relname = any ($1)
        order by 1`,
      [[...CLOSED_TENANT_TABLES]],
    );
    expect(rows.map((row) => row.name)).toEqual([...CLOSED_TENANT_TABLES]);
    expect(rows.filter((row) => !row.rls || !row.force || row.policies > 0 || row.granted)).toEqual([]);
  });

  it('every other table is explicitly classified as non-tenant', async () => {
    const { rows } = await su.query<{ name: string }>(
      `select n.nspname || '.' || c.relname as name
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r', 'p')
          and n.nspname <> all ($1)
          and not exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'workspace_id' and not a.attisdropped)`,
      [EXCLUDED_SCHEMAS],
    );
    expect(rows.map((row) => row.name).filter((name) => !NON_TENANT_TABLES.has(name))).toEqual([]);
  });

  it('only the owner owns tables, and runtime roles cannot bypass RLS except hub_system', async () => {
    const { rows } = await su.query<{ owner: string }>(
      `select distinct pg_get_userbyid(c.relowner) as owner
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r', 'p')`,
    );
    expect(rows.map((row) => row.owner)).toEqual(['hub_owner']);
    const roles = await su.query<{ rolname: string; rolbypassrls: boolean; rolsuper: boolean }>(
      `select rolname, rolbypassrls, rolsuper from pg_roles where rolname like 'hub\\_%' order by rolname`,
    );
    expect(roles.rows).toEqual([
      { rolname: 'hub_app', rolbypassrls: false, rolsuper: false },
      { rolname: 'hub_backup', rolbypassrls: true, rolsuper: false },
      { rolname: 'hub_lookup', rolbypassrls: true, rolsuper: false },
      { rolname: 'hub_owner', rolbypassrls: false, rolsuper: false },
      { rolname: 'hub_system', rolbypassrls: true, rolsuper: false },
    ]);
  });

  it('no role but hub_lookup can create in schema lookup', async () => {
    const { rows } = await su.query<{ rolname: string }>(
      `select rolname from pg_roles
        where not rolsuper and rolname not like 'pg\\_%' and has_schema_privilege(oid, 'lookup', 'CREATE')`,
    );
    expect(rows.map((row) => row.rolname)).toEqual(['hub_lookup']);
  });

  it('lookup functions are SECURITY DEFINER, pin search_path, owned by hub_lookup, not executable by PUBLIC', async () => {
    const { rows } = await su.query<{
      name: string;
      definer: boolean;
      config: string[] | null;
      owner: string;
      public_exec: boolean;
      app_exec: boolean;
    }>(
      `select p.proname as name, p.prosecdef as definer, p.proconfig as config,
              pg_get_userbyid(p.proowner) as owner,
              exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                       where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_exec,
              has_function_privilege('hub_app', p.oid, 'EXECUTE') as app_exec
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'lookup'`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(1);
    for (const row of rows) {
      expect(row, row.name).toMatchObject({ definer: true, owner: 'hub_lookup', public_exec: false, app_exec: true });
      expect(row.config, row.name).toContain('search_path=pg_catalog, public');
    }
  });

  it('no function in public is executable by PUBLIC', async () => {
    const { rows } = await su.query<{ name: string }>(
      `select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                       where a.grantee = 0 and a.privilege_type = 'EXECUTE')`,
    );
    expect(rows).toEqual([]);
  });
});
