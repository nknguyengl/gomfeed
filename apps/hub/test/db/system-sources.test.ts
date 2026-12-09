import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { LeadSettings, Source, SourceList, SystemSourceSummary } from '@gomfeed/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, onTestFinished } from 'vitest';
import { main } from '../../src/cli.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { expectSqlState } from './helpers.ts';
import { createWorkspace, signUp, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';

let hub: TestHub;
let systemPool: pg.Pool;
let appPool: pg.Pool;

interface Workspace {
  owner: SignedUp;
  id: string;
}

interface Run {
  code: number;
  stdout: string[];
  stderr: string[];
}

async function cli(...argv: string[]): Promise<Run> {
  return cliWith({}, ...argv);
}

async function cliWith(env: Record<string, string>, ...argv: string[]): Promise<Run> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(['system', ...argv], {
    env: { SYSTEM_DATABASE_URL: inject('systemUrl'), USER: 'tester', ...env },
    logger: createLogger({ name: 'cli-test', level: 'fatal' }),
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  return { code, stdout, stderr };
}

async function newIndustry(name: string): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into industries (name_vi, name_en, lead_definition, score_criteria, default_keywords, default_service_profile, status)
     values ($1, $1, 'People asking for the service.',
             '{"realClient":"Asks for themselves.","budgetOrDeadline":"A date or a budget.","serviceMatch":"The service.","detail":"Details."}',
             '{dịch vụ}', '{"services":["service"],"tone":"Lịch sự.","notes":""}', 'approved')
     returning id`,
    [name],
  );
  return rows[0]!.id;
}

/** Adds a source to the industry's catalog and answers its id. */
async function addToCatalog(industryId: string, channel: string, action: string, param: string): Promise<string> {
  const run = await cli('industry-sources', 'add', industryId, '--channel', channel, '--action', action, '--param', param, '--reason', 'curated for the test');
  expect(run.stderr).toEqual([]);
  expect(run.code).toBe(0);
  return (JSON.parse(run.stdout[0]!) as { id: string }).id;
}

async function newWorkspace(label: string): Promise<Workspace> {
  const owner = await signUp(hub, label);
  return { owner, id: await createWorkspace(owner.browser, label) };
}

const call = (ws: Workspace, method: string, pathname: string, json?: unknown) => ws.owner.browser.request(`/api/w/${ws.id}${pathname}`, { method, json });

async function pickIndustry(ws: Workspace, industryId: string | null): Promise<Response> {
  const current = await ws.owner.browser.getJson<LeadSettings>(`/api/w/${ws.id}/topics`);
  const { updatedAt: _updatedAt, industry: _industry, ...fields } = current;
  return call(ws, 'PUT', '/topics', { ...fields, industryId });
}

const listSources = async (ws: Workspace) => (await ws.owner.browser.getJson<SourceList>(`/api/w/${ws.id}/sources`)).items;
const reads = (sources: Source[]) => sources.map((s) => `${s.channel}.${s.action}:${Object.values(s.params).join('/')}`).sort();
const summary = (ws: Workspace) => ws.owner.browser.getJson<SystemSourceSummary>(`/api/w/${ws.id}/sources/system-summary`);

async function subscribed(ws: Workspace): Promise<boolean> {
  const { rowCount } = await systemPool.query('select 1 from pool_subscriptions where workspace_id = $1', [ws.id]);
  return rowCount === 1;
}
const addOwn = (ws: Workspace, group: string) => call(ws, 'POST', '/sources', { everyMinutes: 60, channel: 'facebook', action: 'group', backend: 'public', params: { group } });

async function errorCode(res: Response): Promise<string> {
  return ((await res.json()) as { error: { code: string } }).error.code;
}

async function auditCount(action: string, where: string, value: string): Promise<number> {
  const { rows } = await systemPool.query<{ n: number }>(`select count(*)::int as n from audit_log where action = $1 and ${where} = $2`, [action, value]);
  return rows[0]!.n;
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 3 });
  appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 1 });
  hub = await startTestHub();
});

afterAll(async () => {
  await hub?.close();
  await appPool?.end();
  await systemPool?.end();
});

describe('the catalog of sources per industry', () => {
  it('takes public sources of the known kinds, once each, and audits every change', async () => {
    const industry = await newIndustry('Catalog rules');
    const id = await addToCatalog(industry, 'threads', 'search', 'q= cần thợ ');
    expect(await auditCount('industry_source.added', 'target', `industry_source:${id}`)).toBe(1);

    const again = await cli('industry-sources', 'add', industry, '--channel', 'threads', '--action', 'search', '--param', 'q=cần thợ', '--reason', 'same read');
    expect(again).toMatchObject({ code: 1, stderr: ['the industry already has this source'] });
    const unknownKind = await cli('industry-sources', 'add', industry, '--channel', 'x', '--action', 'search', '--param', 'q=thợ', '--reason', 'not a kind');
    expect(unknownKind.code).toBe(1);
    expect(unknownKind.stderr[0]).toContain('x.search is not a source the catalog lists');
    const badParams = await cli('industry-sources', 'add', industry, '--channel', 'facebook', '--action', 'group', '--param', 'group=..', '--reason', 'unreadable');
    expect(badParams.code).toBe(1);
    expect((await cli('industry-sources', 'add', industry, '--channel', 'threads', '--action', 'search', '--param', 'q=thợ')).code).toBe(2);
    expect((await cli('industry-sources', 'add', '00000000-0000-4000-8000-000000000000', '--channel', 'threads', '--action', 'search', '--param', 'q=thợ', '--reason', 'no industry')).code).toBe(1);

    const listed = (await cli('industry-sources', 'list', industry)).stdout.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(listed).toEqual([expect.objectContaining({ id, channel: 'threads', action: 'search', params: { q: 'cần thợ', type: 'recent' }, enabled: true, createdBy: 'cli:tester' })]);

    const off = await cli('industry-sources', 'set', id, '--enabled', 'false', '--reason', 'noisy');
    expect(JSON.parse(off.stdout[0]!)).toMatchObject({ id, enabled: false });
    expect(await auditCount('industry_source.updated', 'target', `industry_source:${id}`)).toBe(1);
    expect((await cli('industry-sources', 'set', id, '--enabled', 'maybe', '--reason', 'typo')).code).toBe(2);

    expect((await cli('industry-sources', 'remove', id, '--reason', 'gone')).code).toBe(0);
    expect(await auditCount('industry_source.removed', 'target', `industry_source:${id}`)).toBe(1);
    expect((await cli('industry-sources', 'remove', id, '--reason', 'gone twice')).code).toBe(1);
    expect((await cli('industry-sources', 'list', industry)).stdout).toEqual(['no sources']);
  });

  it('is closed to workspaces: the app role reads only the enabled sources of one industry, through the lookup', async () => {
    const industry = await newIndustry('Closed catalog');
    await addToCatalog(industry, 'threads', 'search', 'q=đang mở');
    const hidden = await addToCatalog(industry, 'facebook', 'group', 'group=closedcatalog');
    await cli('industry-sources', 'set', hidden, '--enabled', 'false', '--reason', 'hidden');
    const ws = await newWorkspace('catalog-closed');

    const client = await appPool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.workspace_id', $1, true)`, [ws.id]);
      const { rows } = await client.query('select * from lookup.industry_sources($1)', [industry]);
      expect(rows).toEqual([{ channel: 'threads', action: 'search', params: { q: 'đang mở', type: 'recent' } }]);
      await client.query('savepoint denied');
      await expectSqlState(client.query('select * from industry_sources'), '42501');
      await client.query('rollback to savepoint denied');
      await expectSqlState(client.query(`insert into industry_sources (industry_id, channel, action, params, created_by) values ($1, 'threads', 'search', '{"q":"x"}', 'ws')`, [industry]), '42501');
    } finally {
      await client.query('rollback');
      client.release();
    }
  });

});

describe('the pool subscription of a workspace', () => {
  it('follows the industry the workspace picks without copying its catalog, and leaves its own sources alone', async () => {
    const first = await newIndustry('Subscribe first');
    const second = await newIndustry('Subscribe second');
    await addToCatalog(first, 'threads', 'search', 'q=first one');
    await addToCatalog(first, 'facebook', 'group', 'group=sharedgroup');
    await addToCatalog(second, 'threads', 'search', 'q=second one');
    const ws = await newWorkspace('subscribe-follow');
    // The workspace may read one of the catalog's sources as its own too.
    expect((await addOwn(ws, 'sharedgroup')).status).toBe(201);
    expect((await addOwn(ws, 'mygroup')).status).toBe(201);
    expect(await summary(ws)).toEqual({ industry: null, kinds: [], lastDeliveredAt: null });

    expect((await pickIndustry(ws, first)).status).toBe(200);
    expect(reads(await listSources(ws))).toEqual(['facebook.group:mygroup', 'facebook.group:sharedgroup']);
    expect(await subscribed(ws)).toBe(true);
    // Counts per kind only: neither the names nor the params of the system's reads.
    const seen = await summary(ws);
    expect(seen).toEqual({
      industry: { nameVi: 'Subscribe first', nameEn: 'Subscribe first' },
      kinds: [
        { channel: 'facebook', action: 'group', count: 1, ready: 0 },
        { channel: 'threads', action: 'search', count: 1, ready: 0 },
      ],
      lastDeliveredAt: null,
    });
    expect(JSON.stringify(seen)).not.toContain('sharedgroup');

    expect((await pickIndustry(ws, second)).status).toBe(200);
    expect(reads(await listSources(ws))).toEqual(['facebook.group:mygroup', 'facebook.group:sharedgroup']);
    expect((await summary(ws)).kinds).toEqual([{ channel: 'threads', action: 'search', count: 1, ready: 0 }]);

    // No industry: no subscription, and the workspace keeps its own sources.
    expect((await pickIndustry(ws, null)).status).toBe(200);
    expect(await subscribed(ws)).toBe(false);
    expect(reads(await listSources(ws))).toEqual(['facebook.group:mygroup', 'facebook.group:sharedgroup']);
  });

  it('refuses a kind only the system reads', async () => {
    const ws = await newWorkspace('subscribe-system-only');
    const res = await call(ws, 'POST', '/sources', { everyMinutes: 60, channel: 'youtube', action: 'channel', backend: 'public', params: { channel: 'UCabcdefghijklmnopqrstuv' } });
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe('BAD_INPUT');
  });

  it('reports the workspaces a catalog serves when it is synced', async () => {
    const industry = await newIndustry('Subscribe sync');
    await addToCatalog(industry, 'threads', 'search', 'q=kept');
    const ws = await newWorkspace('subscribe-sync');
    await newWorkspace('subscribe-sync-other');
    expect((await pickIndustry(ws, industry)).status).toBe(200);
    // A deleted workspace keeps its subscription for a restore, but the catalog no longer serves it.
    const deleted = await newWorkspace('subscribe-sync-deleted');
    expect((await pickIndustry(deleted, industry)).status).toBe(200);
    await systemPool.query('update organization set deleted_at = now() where id = $1', [deleted.id]);

    await addToCatalog(industry, 'facebook', 'group', 'group=newgroup');
    const sync = await cli('industry-sources', 'sync', industry, '--reason', 'catalog changed');
    expect(sync.code).toBe(0);
    expect(JSON.parse(sync.stdout[0]!)).toEqual({ industryId: industry, workspaces: 1 });
    // The new catalog source reaches the workspace through its subscription, without a copy.
    expect(await listSources(ws)).toEqual([]);
    expect((await summary(ws)).kinds).toHaveLength(2);
  });
});

describe('sources a workspace adds itself', () => {
  it('have no limit', async () => {
    const ws = await newWorkspace('own-no-limit');
    for (let n = 1; n <= 7; n++) expect((await addOwn(ws, `own${n}`)).status).toBe(201);
    expect(await listSources(ws)).toHaveLength(7);
    // Every source is the workspace's own: each can be edited and removed.
    const [first] = (await listSources(ws)) as [Source];
    expect((await call(ws, 'PATCH', `/sources/${first.id}`, { everyMinutes: 30 })).status).toBe(204);
    expect((await call(ws, 'DELETE', `/sources/${first.id}`)).status).toBe(204);
  });
});

describe('retiring an industry', () => {
  it('keeps a workspace on a retired industry it uses, and hides it from the others', async () => {
    const industry = await newIndustry('Retire and keep');
    const user = await newWorkspace('retire-keep');
    expect((await pickIndustry(user, industry)).status).toBe(200);
    const run = await cli('industries', 'retire', industry, '--reason', 'smoke test entry');
    expect(run.stderr).toEqual([]);
    expect(JSON.parse(run.stdout[0]!)).toMatchObject({ industry: { id: industry, status: 'retired', reviewedBy: 'cli:tester' }, moved: 0 });
    expect(await auditCount('industry.retired', 'target', `industry:${industry}`)).toBe(1);

    // The workspace still reads it and may save its settings; another one can neither see nor pick it.
    const settings = await user.owner.browser.getJson<LeadSettings>(`/api/w/${user.id}/topics`);
    expect(settings.industry).toMatchObject({ id: industry, status: 'retired' });
    expect((await pickIndustry(user, industry)).status).toBe(200);
    const other = await newWorkspace('retire-other');
    expect((await pickIndustry(other, industry)).status).toBe(400);

    const twice = await cli('industries', 'retire', industry, '--reason', 'again');
    expect(twice.code).toBe(1);
    expect(twice.stderr[0]).toContain('is retired');
  });

  it('moves the workspaces to another industry and its pool, keeping their own sources and settings', async () => {
    const from = await newIndustry('Retire and move');
    const to = await newIndustry('Retire target');
    await addToCatalog(to, 'reddit', 'subreddit', 'sub=retiretarget');
    const ws = await newWorkspace('retire-move');
    expect((await pickIndustry(ws, from)).status).toBe(200);
    expect((await addOwn(ws, 'retire-own-group')).status).toBe(201);
    await systemPool.query(`insert into pool_feed_optouts (workspace_id, channel, action, params) values ($1, 'threads', 'search', '{"q":"old"}')`, [ws.id]);
    const before = await ws.owner.browser.getJson<LeadSettings>(`/api/w/${ws.id}/topics`);

    const notApproved = await cli('industries', 'retire', from, '--reason', 'x', '--move-to', from);
    expect(notApproved.code).toBe(1);
    const run = await cli('industries', 'retire', from, '--reason', 'duplicate of Retire target', '--move-to', to);
    expect(run.stderr).toEqual([]);
    expect(JSON.parse(run.stdout[0]!)).toEqual({ industry: expect.objectContaining({ status: 'retired' }), moved: 1 });

    const after = await ws.owner.browser.getJson<LeadSettings>(`/api/w/${ws.id}/topics`);
    expect(after).toMatchObject({ industryId: to, keywords: before.keywords, serviceProfile: before.serviceProfile });
    expect(reads(await listSources(ws))).toEqual(['facebook.group:retire-own-group']);
    expect(await subscribed(ws)).toBe(true);
    expect((await systemPool.query('select 1 from pool_feed_optouts where workspace_id = $1', [ws.id])).rows).toEqual([]);
    expect((await summary(ws)).kinds).toEqual([{ channel: 'reddit', action: 'subreddit', count: 1, ready: 0 }]);
    expect(await auditCount('industry.moved', 'workspace_id', ws.id)).toBe(1);
  });

  it('updates the profile of an approved industry from a file and records what changed', async () => {
    const industry = await newIndustry('Update me');
    await systemPool.query(`update industries set default_exclude_keywords = '{bên em nhận}' where id = $1`, [industry]);
    const dir = mkdtempSync(path.join(tmpdir(), 'industry-update-'));
    try {
      const file = path.join(dir, 'profile.json');
      const profile = {
        nameVi: 'Sửa hồ sơ',
        nameEn: 'Update me',
        leadDefinition: 'People asking for the service, anywhere.',
        scoreCriteria: { realClient: 'Asks for themselves.', budgetOrDeadline: 'A date or a budget.', serviceMatch: 'The service.', detail: 'Details.' },
        defaultKeywords: ['dịch vụ'],
        defaultServiceProfile: { services: ['service'], tone: 'Lịch sự.', notes: '' },
      };
      writeFileSync(file, JSON.stringify(profile));
      const run = await cli('industries', 'update', industry, '--file', file, '--reason', 'broader definition');
      expect(run.stderr).toEqual([]);
      expect(JSON.parse(run.stdout[0]!)).toMatchObject({ id: industry, nameVi: 'Sửa hồ sơ', changed: ['nameVi', 'leadDefinition', 'defaultServiceProfile'] });
      const { rows } = await systemPool.query(`select metadata from audit_log where action = 'industry.updated' and target = $1`, [`industry:${industry}`]);
      expect(rows).toEqual([{ metadata: expect.objectContaining({ changed: ['nameVi', 'leadDefinition', 'defaultServiceProfile'], reason: 'broader definition' }) }]);
      // A profile written before exclude keywords existed leaves the industry's own in place.
      const excludes = async () => (await systemPool.query(`select default_exclude_keywords from industries where id = $1`, [industry])).rows[0].default_exclude_keywords;
      expect(await excludes()).toEqual(['bên em nhận']);
      writeFileSync(file, JSON.stringify({ ...profile, defaultExcludeKeywords: [] }));
      expect(JSON.parse((await cli('industries', 'update', industry, '--file', file, '--reason', 'no excludes')).stdout[0]!).changed).toEqual(['defaultExcludeKeywords']);
      expect(await excludes()).toEqual([]);

      writeFileSync(file, '{"nameVi":"x"}');
      expect((await cli('industries', 'update', industry, '--file', file, '--reason', 'bad')).code).toBe(1);
      expect((await cli('industries', 'update', industry, '--reason', 'no file')).code).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * The hub model the keyword rewriter asks, as an Ollama server: it answers the same two lists for
 * every industry, and a reply that is not JSON for one whose name says "Broken".
 */
describe('rewriting the keywords of the catalog', () => {
  let server: Server;
  let llm: Record<string, string>;
  const asked: string[] = [];
  const NEW = { defaultKeywords: ['cần in hộp', 'ai nhận in'], defaultExcludeKeywords: ['bên em nhận'] };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { messages: { role: string; content: string }[] };
        const user = body.messages.find((m) => m.role === 'user')?.content ?? '';
        asked.push(user);
        const content = user.includes('Broken') ? 'Sorry, no lists.' : JSON.stringify({ ...NEW, defaultExcludeKeywords: ['inbox', ...NEW.defaultExcludeKeywords] });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: { role: 'assistant', content }, prompt_eval_count: 30, eval_count: 7 }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    llm = { HUB_LLM_KIND: 'ollama', HUB_LLM_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, HUB_LLM_MODEL_CLASSIFY: 'fake-rewriter' };
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  });

  const lists = async (id: string) =>
    (await systemPool.query(`select default_keywords, default_exclude_keywords from industries where id = $1`, [id])).rows[0] as { default_keywords: string[]; default_exclude_keywords: string[] };
  const workspaceLists = async (ws: Workspace) =>
    (await systemPool.query(`select keywords, exclude_keywords from lead_settings where workspace_id = $1`, [ws.id])).rows[0] as { keywords: string[]; exclude_keywords: string[] };

  it('prints the old and new lists and writes nothing without --apply', async () => {
    const industry = await newIndustry('Rewrite dry run');
    const run = await cliWith(llm, 'industries', 'rewrite-keywords', '--id', industry);
    expect(run.stderr).toEqual([]);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout[0]!)).toEqual({
      id: industry,
      nameVi: 'Rewrite dry run',
      keywords: { before: ['dịch vụ'], after: NEW.defaultKeywords },
      excludeKeywords: { before: [], after: NEW.defaultExcludeKeywords },
      tokens: { input: 30, output: 7 },
    });
    expect(run.stdout[1]).toBe('would change 1, unchanged 0, failed 0');
    expect(asked.at(-1)).toContain('Name: Rewrite dry run / Rewrite dry run');
    expect(await lists(industry)).toEqual({ default_keywords: ['dịch vụ'], default_exclude_keywords: [] });
    expect(await auditCount('industry.updated', 'target', `industry:${industry}`)).toBe(0);
  });

  it('writes the industry with --apply, and one that fails leaves the others written', async () => {
    const good = await newIndustry('Rewrite apply');
    const broken = await newIndustry('Rewrite Broken');
    const ws = await newWorkspace('rewrite-apply');
    expect((await pickIndustry(ws, good)).status).toBe(200);
    const before = await workspaceLists(ws);
    const run = await cliWith(llm, 'industries', 'rewrite-keywords', '--id', broken, '--id', good, '--apply', '--reason', 'buyer voice');
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout[0]!)).toMatchObject({ id: broken, error: expect.stringMatching(/no usable lists/) });
    expect(JSON.parse(run.stdout[1]!)).toMatchObject({ id: good, applied: true, workspaces: 0 });
    expect(run.stdout[2]).toBe('changed 1, unchanged 0, failed 1');
    expect(await lists(good)).toEqual({ default_keywords: NEW.defaultKeywords, default_exclude_keywords: NEW.defaultExcludeKeywords });
    expect(await lists(broken)).toEqual({ default_keywords: ['dịch vụ'], default_exclude_keywords: [] });
    const { rows } = await systemPool.query(`select metadata from audit_log where action = 'industry.updated' and target = $1`, [`industry:${good}`]);
    expect(rows).toEqual([{ metadata: expect.objectContaining({ changed: ['defaultKeywords', 'defaultExcludeKeywords'], reason: 'buyer voice' }) }]);
    // Without --workspaces the workspace keeps its own lists.
    expect(await workspaceLists(ws)).toEqual(before);
  });

  it('with --workspaces replaces the lists of the live workspaces on the industry only', async () => {
    const industry = await newIndustry('Rewrite workspaces');
    const other = await newIndustry('Rewrite other');
    const [on, gone, elsewhere] = await Promise.all([newWorkspace('rewrite-on'), newWorkspace('rewrite-gone'), newWorkspace('rewrite-elsewhere')]);
    for (const [ws, id] of [[on, industry], [gone, industry], [elsewhere, other]] as const) expect((await pickIndustry(ws, id)).status).toBe(200);
    await systemPool.query(`update organization set deleted_at = now() where id = $1`, [gone.id]);
    const [goneBefore, elsewhereBefore] = [await workspaceLists(gone), await workspaceLists(elsewhere)];

    const run = await cliWith(llm, 'industries', 'rewrite-keywords', '--id', industry, '--apply', '--workspaces', '--reason', 'no real users yet');
    expect(run.stderr).toEqual([]);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout[0]!)).toMatchObject({ id: industry, applied: true, workspaces: 1 });
    expect(await workspaceLists(on)).toEqual({ keywords: NEW.defaultKeywords, exclude_keywords: NEW.defaultExcludeKeywords });
    expect(await workspaceLists(gone)).toEqual(goneBefore);
    expect(await workspaceLists(elsewhere)).toEqual(elsewhereBefore);
    const { rows } = await systemPool.query(`select actor_type, metadata from audit_log where action = 'lead.settings_updated' and workspace_id = $1 and metadata->>'reason' = 'no real users yet'`, [on.id]);
    expect(rows).toEqual([{ actor_type: 'system', metadata: expect.objectContaining({ keywords: NEW.defaultKeywords, excludeKeywords: NEW.defaultExcludeKeywords, industryId: industry }) }]);
  });

  it('refuses an industry that is neither approved nor retired before asking the model', async () => {
    const pending = await newIndustry('Rewrite pending');
    await systemPool.query(`update industries set status = 'pending' where id = $1`, [pending]);
    const calls = asked.length;
    const run = await cliWith(llm, 'industries', 'rewrite-keywords', '--id', pending);
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout[0]!)).toMatchObject({ id: pending, error: expect.stringMatching(/is pending/) });
    expect(asked).toHaveLength(calls);
  });

  it.each([
    [['--workspaces'], /--workspaces goes with --apply/],
    [['--apply'], /--reason is required/],
    [['--reason', 'r'], /--reason goes with --apply/],
    [['--id', ' '], /--id needs/],
  ])('exits 2 on bad flags: %j', async (argv, message) => {
    const run = await cliWith(llm, 'industries', 'rewrite-keywords', ...argv);
    expect(run.code).toBe(2);
    expect(run.stderr.join('\n')).toMatch(message);
  });
});

/**
 * The hub model `industries create` asks, as an Ollama server: it names the industry whose id the
 * description carries after "match:", or drafts one named after the description's first word.
 */
describe('creating a catalog industry from a description', () => {
  let server: Server;
  let llm: Record<string, string>;
  const company = { name: '', summary: '', services: [], area: '', customers: [] };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { messages: { role: string; content: string }[] };
        const user = body.messages.find((m) => m.role === 'user')?.content ?? '';
        const matchId = /match:([0-9a-f-]{36})/.exec(user)?.[1] ?? null;
        const name = /Ngành(\S+)/.exec(user)?.[0] ?? 'Ngành';
        const reply = {
          matchId,
          proposal: matchId
            ? null
            : {
                nameVi: name,
                nameEn: `Trade ${name}`,
                leadDefinition: 'People asking for a quote.',
                scoreCriteria: { realClient: 'a', budgetOrDeadline: 'b', serviceMatch: 'c', detail: 'd' },
                defaultKeywords: ['cần mua nhà', 'tìm căn hộ'],
                defaultExcludeKeywords: ['bên em bán'],
                defaultServiceProfile: { services: ['căn hộ'], tone: 'Lịch sự.', notes: 'Khu vực Quận 7' },
              },
          reason: 'Buyers ask in public.',
          company,
          sources: [
            { kind: 'threads.search', value: 'cần mua căn hộ', why: 'Người mua hỏi giá' },
            { kind: 'reddit.subreddit', value: 'vietnam', why: 'Diễn đàn chung' },
            { kind: 'facebook.group', value: 'nhadatmau', why: 'Nhóm mua bán' },
          ],
        };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: { role: 'assistant', content: JSON.stringify(reply) }, prompt_eval_count: 40, eval_count: 9 }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    llm = { HUB_LLM_KIND: 'ollama', HUB_LLM_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, HUB_LLM_MODEL_CLASSIFY: 'fake-drafter' };
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  });

  const industryNamed = async (nameVi: string) =>
    (await systemPool.query(`select id, status, priority, created_by_workspace_id, default_service_profile from industries where name_vi = $1`, [nameVi])).rows as {
      id: string;
      status: string;
      priority: boolean;
      created_by_workspace_id: string | null;
      default_service_profile: { notes: string };
    }[];

  it('prints the draft without its Facebook groups and writes nothing without --apply', async () => {
    const run = await cliWith(llm, 'industries', 'create', '--description', 'NgànhDryRun: bán căn hộ cho người mua ở thật');
    expect(run.stderr).toEqual([]);
    expect(run.code).toBe(0);
    const draft = JSON.parse(run.stdout.join('\n')) as { profile: { nameVi: string }; sources: { channel: string }[]; tokens: unknown };
    expect(draft.profile.nameVi).toBe('NgànhDryRun:');
    // The model's groups are left out; its other sources come first, the keywords' searches fill up the rest.
    expect(draft.sources.map((s) => s.channel)).not.toContain('facebook');
    // Vietnamese keywords: the model's Reddit suggestion is dropped too.
    expect(draft.sources[0]!.channel).toBe('threads');
    expect(draft.sources.map((s) => s.channel)).not.toContain('reddit');
    expect(draft.tokens).toEqual({ input: 40, output: 9 });
    expect(await industryNamed('NgànhDryRun:')).toEqual([]);
  });

  /** Drafts from `description` and saves the printed draft, as the operator does before writing it. */
  const savedDraft = async (description: string, edit: (draft: { profile: Record<string, unknown>; sources: Record<string, unknown>[] }) => void = () => {}) => {
    const run = await cliWith(llm, 'industries', 'create', '--description', description);
    expect(run.code).toBe(0);
    const draft = JSON.parse(run.stdout.join('\n')) as { profile: Record<string, unknown>; sources: Record<string, unknown>[] };
    edit(draft);
    const dir = mkdtempSync(path.join(tmpdir(), 'industry-draft-'));
    const file = path.join(dir, 'draft.json');
    writeFileSync(file, JSON.stringify(draft));
    return file;
  };

  it('with --from and --apply writes the reviewed draft as an approved operator industry, with its sources, priority and audits', async () => {
    // The operator edits the draft before writing it: what is written is that file, not a new draft.
    const file = await savedDraft('NgànhApply: bán căn hộ cho người mua ở thật', (draft) => {
      draft.profile.leadDefinition = 'People asking for a flat to live in.';
    });
    // Other files share the database: a priority industry left behind would be searched, read and labelled there.
    onTestFinished(async () => { await systemPool.query(`update industries set priority = false where name_vi like 'NgànhApply%'`); });
    const run = await cliWith(llm, 'industries', 'create', '--from', file, '--priority', '--apply', '--reason', 'popular industry');
    expect(run.stderr).toEqual([]);
    expect(run.code).toBe(0);
    const [row] = await industryNamed('NgànhApply:');
    expect(row).toMatchObject({ status: 'approved', priority: true, created_by_workspace_id: null, default_service_profile: expect.objectContaining({ notes: '' }) });
    const written = await systemPool.query(`select lead_definition from industries where id = $1`, [row!.id]);
    expect(written.rows[0].lead_definition).toBe('People asking for a flat to live in.');
    const created = JSON.parse(run.stdout.at(-1)!) as { industry: { id: string; priority: boolean }; sources: number };
    expect(created.industry).toMatchObject({ id: row!.id, priority: true });
    const sources = await systemPool.query(`select channel, action, params, note from industry_sources where industry_id = $1`, [row!.id]);
    expect(sources.rows).toEqual(
      expect.arrayContaining([
        { channel: 'threads', action: 'search', params: { q: 'cần mua căn hộ', type: 'recent' }, note: 'Người mua hỏi giá' },
      ]),
    );
    expect(sources.rows.map((r) => r.channel)).not.toContain('facebook');
    expect(sources.rows.map((r) => r.channel)).not.toContain('reddit');
    expect(await auditCount('industry.created', 'target', `industry:${row!.id}`)).toBe(1);
    const sourceAudits = await systemPool.query(`select count(*)::int as n from audit_log a join industry_sources s on a.target = 'industry_source:' || s.id where a.action = 'industry_source.added' and s.industry_id = $1`, [row!.id]);
    expect(sourceAudits.rows[0].n).toBe(sources.rows.length);
    expect(created.sources).toBe(sources.rows.length);

    // The same name again is a conflict, and nothing is added.
    const again = await cliWith(llm, 'industries', 'create', '--from', file, '--apply', '--reason', 'popular industry');
    expect(again.code).toBe(1);
    expect(again.stderr.join('\n')).toMatch(/already has this name/);
    expect(await industryNamed('NgànhApply:')).toHaveLength(1);
  });

  it('refuses a draft file that lists a Facebook group, and writes nothing', async () => {
    const file = await savedDraft('NgànhGroup: bán căn hộ cho người mua ở thật', (draft) => {
      draft.sources.push({ channel: 'facebook', action: 'group', params: { url: 'https://www.facebook.com/groups/nhadatmau' }, why: 'Nhóm mua bán' });
    });
    const run = await cliWith(llm, 'industries', 'create', '--from', file, '--apply', '--reason', 'popular industry');
    expect(run.code).toBe(2);
    expect(run.stderr.join('\n')).toMatch(/Facebook group/);
    expect(await industryNamed('NgànhGroup:')).toEqual([]);
  });

  it('creates nothing when the model names an industry the catalog has', async () => {
    const known = await newIndustry('Create known');
    const run = await cliWith(llm, 'industries', 'create', '--description', `Bán hàng như ngành match:${known}`);
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout[0]!)).toMatchObject({ match: { id: known, nameVi: 'Create known' } });
    expect(run.stderr.join('\n')).toMatch(/already has this industry/);
  });

  it('makes an approved industry priority and back, and refuses a pending one', async () => {
    const industry = await newIndustry('Priority switch');
    const on = await cli('industries', 'priority', industry, '--on', '--reason', 'popular industry');
    expect(on.code).toBe(0);
    expect(JSON.parse(on.stdout[0]!)).toMatchObject({ id: industry, priority: true, changed: ['priority'] });
    const off = await cli('industries', 'priority', industry, '--off', '--reason', 'popular industry');
    expect(JSON.parse(off.stdout[0]!)).toMatchObject({ priority: false, changed: ['priority'] });
    // Already off: nothing is written or audited.
    const again = await cli('industries', 'priority', industry, '--off', '--reason', 'popular industry');
    expect(JSON.parse(again.stdout[0]!)).toMatchObject({ id: industry, priority: false, changed: [] });
    expect(await auditCount('industry.updated', 'target', `industry:${industry}`)).toBe(2);
    await systemPool.query(`update industries set status = 'pending' where id = $1`, [industry]);
    const pending = await cli('industries', 'priority', industry, '--on', '--reason', 'popular industry');
    expect(pending.code).toBe(1);
  });

  it.each([
    [['industries', 'priority', 'x', '--reason', 'popular'], /exactly one of --on and --off/],
    [['industries', 'priority', '--on', '--reason', 'popular'], /exactly one industry id/],
    [['industries', 'create', '--description', 'short'], /--description needs/],
    [['industries', 'create', '--description', 'NgànhX: một mô tả đủ dài', '--apply', '--reason', 'popular'], /--description only drafts/],
    [['industries', 'create', '--description', 'NgànhX: một mô tả đủ dài', '--priority'], /--description only drafts/],
    [['industries', 'create', '--from', 'draft.json', '--reason', 'popular'], /--from writes the draft only with --apply/],
    [['industries', 'create', '--apply', '--reason', 'popular'], /exactly one of --description \(draft\) and --from \(write\)/],
  ])('exits 2 on bad flags: %j', async (argv, message) => {
    const run = await cliWith(llm, ...argv);
    expect(run.code).toBe(2);
    expect(run.stderr.join('\n')).toMatch(message);
  });
});
