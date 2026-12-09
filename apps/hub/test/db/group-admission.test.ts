import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { nameGroupSources } from '../../src/modules/collect/app/system-sources.ts';
import { CollectRunner, RsshubFetchError, type RsshubFeed, type RsshubFetcher } from '../../src/modules/collect/index.ts';
import type { TenantDb } from '../../src/platform/db/with-tenant.ts';
import { TENANT_DB } from '../../src/platform/nest/db-tokens.ts';
import { startTestHub, type TestHub } from './hub-client.ts';
import { newIndustry, newWorkspace } from './pool-helpers.ts';

/** RSSHub that answers nothing: the tick's reads fail quietly, only the sources matter here. */
const offline: RsshubFetcher = {
  fetch: (): Promise<RsshubFeed> => Promise.reject(new RsshubFetchError('UPSTREAM_BROKEN', 'offline')),
  close: () => Promise.resolve(),
};

let hub: TestHub;
let systemPool: pg.Pool;
/** The hub's own role: the lookup functions are granted to it alone. */
let appPool: pg.Pool;

/** Runs `query` in a pool frame, as discovery calls the lookup functions. */
async function inPoolFrame<T extends pg.QueryResultRow>(query: string, params: unknown[]): Promise<T[]> {
  const client = await appPool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('app.pool', 'on', true)`);
    const { rows } = await client.query<T>(query, params);
    await client.query('commit');
    return rows;
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}

const admit = (industryId: string, group: string) =>
  inPoolFrame('select lookup.admit_group_source($1, $2, $3)', [industryId, group, 'auto: 3/20 buyer posts']);
const retire = (industryId: string, group: string) =>
  inPoolFrame('select lookup.retire_group_source($1, $2, $3)', [industryId, group, 'retired: 2 new posts in 7 days']);

const nameGroups = (workspaceId: string) => hub.app.get<TenantDb>(TENANT_DB).withTenant(workspaceId, (tx) => nameGroupSources(tx, workspaceId));

async function groupSources(workspaceId: string) {
  const { rows } = await systemPool.query<{ group: string; enabled: boolean }>(
    `select params->>'group' as group, enabled from sources
     where workspace_id = $1 and channel = 'facebook' and action = 'group' order by 1, 2`,
    [workspaceId],
  );
  return rows;
}

const tag = () => randomUUID().slice(0, 8);

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 2 });
  hub = await startTestHub({ env: { HUB_POOL: 'on' }, collect: { rsshub: offline } });
});

afterAll(async () => {
  await hub?.app.get(CollectRunner).idle();
  await hub?.close();
  await systemPool?.end();
  await appPool?.end();
});

/** The catalog's groups a workspace is served, counted as `lookup.pool_summary` counts them. */
async function servedGroups(workspaceId: string): Promise<number> {
  const client = await appPool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('app.workspace_id', $1, true)`, [workspaceId]);
    const { rows } = await client.query<{ sources: number }>(`select sources from lookup.pool_summary() where channel = 'facebook' and action = 'group'`);
    await client.query('commit');
    return rows[0]?.sources ?? 0;
  } finally {
    client.release();
  }
}

describe('an admitted group', () => {
  it('is in the pool catalog and served to every workspace of its industry at once, and no other, without a copy in any of them', async () => {
    const industryId = await newIndustry(systemPool, `Admission ${tag()}`);
    const otherIndustry = await newIndustry(systemPool, `Admission other ${tag()}`);
    const one = await newWorkspace(hub, systemPool, `admit-one-${tag()}`, industryId);
    const two = await newWorkspace(hub, systemPool, `admit-two-${tag()}`, industryId);
    const other = await newWorkspace(hub, systemPool, `admit-other-${tag()}`, otherIndustry);
    const group = `admitted-${tag()}`;
    await admit(industryId, group);

    const catalog = await inPoolFrame<{ params: { group: string } }>(
      `select params from lookup.pool_catalog() where channel = 'facebook' and action = 'group' and params = $1`,
      [{ group }],
    );
    expect(catalog).toHaveLength(1);
    expect([await servedGroups(one), await servedGroups(two), await servedGroups(other)]).toEqual([1, 1, 0]);

    const runner = hub.app.get(CollectRunner);
    await runner.tick();
    await runner.idle();
    for (const ws of [one, two, other]) expect(await groupSources(ws)).toEqual([]);

    // Retired, it is no longer served.
    await retire(industryId, group);
    expect(await servedGroups(one)).toBe(0);
  });
});

describe('naming group sources', () => {
  it('labels the group sources without a label after the name discovery read, and leaves a label a member wrote', async () => {
    const industryId = await newIndustry(systemPool, `Names ${tag()}`);
    const ws = await newWorkspace(hub, systemPool, `names-${tag()}`, industryId);
    const [named, late, own, nameless] = [`named${tag()}`, `late${tag()}`, `own${tag()}`, `nameless${tag()}`];
    const candidate = (group: string, title: string | null) =>
      systemPool.query(`insert into group_candidates (channel, group_key, title, found_by, found_industry_id) values ('facebook', $1, $2, 'search', $3)`, [group, title, industryId]);
    const labels = async () =>
      Object.fromEntries(
        (await systemPool.query<{ group: string; label: string | null }>(`select params->>'group' as group, label from sources where workspace_id = $1`, [ws])).rows.map((r) => [r.group, r.label]),
      );
    await candidate(named, '  Hội in ấn bao bì  ');
    await candidate(late, null);
    await candidate(own, 'Tên nhóm thật');
    await candidate(nameless, '   ');
    const labelled = `labelled${tag()}`;
    for (const group of [named, late, nameless]) {
      await systemPool.query(`insert into sources (workspace_id, channel, action, params, backend, every_minutes) values ($1, 'facebook', 'group', $2, 'public', 60)`, [ws, { group }]);
    }
    await systemPool.query(
      `insert into sources (workspace_id, channel, action, params, backend, every_minutes, label)
       values ($1, 'facebook', 'group', $2, 'account', 60, null), ($1, 'facebook', 'group', $3, 'public', 60, 'Tên tôi đặt')`,
      [ws, { group: own.toUpperCase() }, { group: labelled }],
    );

    expect(await nameGroups(ws)).toBe(2);
    expect(await labels()).toEqual({ [named]: 'Hội in ấn bao bì', [late]: null, [nameless]: null, [own.toUpperCase()]: 'Tên nhóm thật', [labelled]: 'Tên tôi đặt' });

    await systemPool.query(`update group_candidates set title = $2 where group_key = $1`, [late, 'x'.repeat(140)]);
    await systemPool.query(`update group_candidates set title = 'Tên khác' where group_key = $1`, [named]);
    expect(await nameGroups(ws)).toBe(1);
    expect(await labels()).toMatchObject({ [named]: 'Hội in ấn bao bì', [late]: 'x'.repeat(100) });
  });
});
