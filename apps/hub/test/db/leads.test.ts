import { AssignmentRule, DEFAULT_SERVICE_PROFILE, SCORE_WEIGHTS, type Lead, type LeadCounts, type LeadDetail, type LeadPage, type LeadSettings, type LlmProvider, LlmProviderList, LlmProviderPage, type LlmRouting } from '@gomfeed/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ClassifyRunner } from '../../src/modules/classify/index.ts';
import { ItemStore } from '../../src/modules/collect/index.ts';
import type { CollectedItem } from '../../src/modules/collect/domain/item-mapping.ts';
import { LeadPipeline } from '../../src/modules/leads/index.ts';
import { updateLead } from '../../src/modules/leads/app/lead-records.ts';
import type { TenantDb } from '../../src/platform/db/with-tenant.ts';
import { everyTask } from '../../src/modules/llm/app/hub-models.ts';
import type { JsonCompletion, LlmClient } from '../../src/platform/llm/llm-client.ts';
import { TENANT_DB } from '../../src/platform/nest/db-tokens.ts';
import { TenantTx } from '../../src/platform/nest/tenant-transaction.ts';
import { lastSignalId, signalsAfter } from './helpers.ts';
import { createWorkspace, openEvents, signUp, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';

/**
 * The hub's default model, scripted by the post text: "cần làm app" and "ảnh cưới" are leads (the
 * classifier flags "ảnh cưới" as matching the industry); "bad-detect" and "bad-score" get replies
 * that do not match the schema of that step; "low-score" scores 0 on every criterion the model rates.
 * Every system prompt of a lead step is kept, to check what the model was told.
 */
const leadPrompts: { schema: string; system: string; user: string }[] = [];
const fakeLlm: LlmClient = {
  model: 'fake-lead-model',
  async complete(request: JsonCompletion) {
    const text = request.messages.at(-1)?.content ?? '';
    const reply = (body: unknown) => ({ text: JSON.stringify(body), inputTokens: 12, outputTokens: 4 });
    if (request.schemaName?.startsWith('lead_')) leadPrompts.push({ schema: request.schemaName, system: request.messages[0]?.content ?? '', user: request.messages[1]?.content ?? '' });
    switch (request.schemaName) {
      case 'lead_detection':
        if (text.includes('bad-detect')) return reply({ lead: true });
        return reply({ isLead: /cần làm app|ảnh cưới/.test(text.toLowerCase()), reason: 'scripted' });
      case 'lead_score': {
        if (text.includes('bad-score')) return reply({ realClient: 'very' });
        const v = text.includes('low-score') ? 0 : 1;
        return reply({ realClient: v, budgetOrDeadline: v, serviceMatch: v, detail: v, reason: 'scripted' });
      }
      case 'lead_draft':
        return reply({ text: 'Chào bạn, bên mình làm được app này.' });
      case 'topics':
        return reply({ ai: false, tech: false, politics: false, industryMatch: text.includes('ảnh cưới') });
      default:
        return reply({ ok: true });
    }
  },
};

let hub: TestHub;
let systemPool: pg.Pool;
/** An approved industry every test workspace may pick. */
let industryId: string;

interface Workspace {
  owner: SignedUp;
  id: string;
}

async function newWorkspace(label: string): Promise<Workspace> {
  const owner = await signUp(hub, label);
  return { owner, id: await createWorkspace(owner.browser, label) };
}

async function addMember(ws: Workspace, label: string, role: 'operator' | 'viewer'): Promise<SignedUp & { memberId: string }> {
  const member = await signUp(hub, label);
  const invited = await ws.owner.browser.post('/api/auth/organization/invite-member', { email: member.email, role, organizationId: ws.id });
  expect(invited.status).toBe(200);
  const { rows: invitations } = await systemPool.query<{ id: string }>(
    `select id from invitation where organization_id = $1 and email = $2 and status = 'pending'`,
    [ws.id, member.email],
  );
  expect((await member.browser.post('/api/auth/organization/accept-invitation', { invitationId: invitations[0]!.id })).status).toBe(200);
  return { ...member, memberId: await memberIdOf(ws.id, member.userId) };
}

async function memberIdOf(workspaceId: string, userId: string): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>('select id from member where organization_id = $1 and user_id = $2', [workspaceId, userId]);
  return rows[0]!.id;
}

function inTenant<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
  const tenantDb = hub.app.get<TenantDb>(TENANT_DB);
  const tenant = hub.app.get(TenantTx);
  return tenantDb.withTenant(workspaceId, (tx) => tenant.run(workspaceId, tx, fn));
}

const call = (browser: SignedUp['browser'], ws: Workspace, method: string, pathname: string, json?: unknown) =>
  browser.request(`/api/w/${ws.id}${pathname}`, { method, json });

async function createSource(ws: Workspace, group: string): Promise<string> {
  const res = await call(ws.owner.browser, ws, 'POST', '/sources', { everyMinutes: 60, channel: 'facebook', action: 'group', backend: 'public', params: { group } });
  if (res.status !== 201) throw new Error(`create source → ${res.status}: ${await res.text()}`);
  return ((await res.json()) as { id: string }).id;
}

/** Saves lead settings (which also puts the workspace on the pipeline's list). */
async function saveSettings(ws: Workspace, changes: Partial<Omit<LeadSettings, 'updatedAt'>> = {}): Promise<Response> {
  const current = await ws.owner.browser.getJson<LeadSettings>(`/api/w/${ws.id}/topics`);
  const { updatedAt: _updatedAt, ...input } = current;
  const { industry: _industry, ...fields } = input;
  return call(ws.owner.browser, ws, 'PUT', '/topics', { ...fields, industryId, keywords: ['làm app'], ...changes });
}

const collected = (nativeId: string, text: string, author: string): CollectedItem => ({
  channel: 'facebook',
  nativeId,
  url: `https://www.facebook.com/groups/g/posts/${nativeId}/`,
  author,
  text,
  postedAt: null,
  raw: { nativeId },
});

const upsert = (ws: Workspace, sourceId: string, items: CollectedItem[]) => inTenant(ws.id, () => hub.app.get(ItemStore).upsert(sourceId, items));
const pipeline = () => hub.app.get(LeadPipeline);
const rule = (sourceId: string, memberId: string) => AssignmentRule.parse({ sourceId, memberId });

async function eventually(check: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function itemId(ws: Workspace, nativeId: string): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>('select id from items where workspace_id = $1 and native_id = $2', [ws.id, nativeId]);
  return rows[0]!.id;
}

interface LeadState {
  id: string;
  status: string;
  version: number;
  score: number | null;
  score_failures: number;
  draft_text: string | null;
  assignee_member_id: string | null;
  author_recently_contacted: boolean;
}

async function leadOf(ws: Workspace, nativeId: string): Promise<LeadState | undefined> {
  const { rows } = await systemPool.query<LeadState>(
    `select l.id, l.status, l.version, l.score, l.score_failures, l.draft_text, l.assignee_member_id, l.author_recently_contacted
       from leads l join items i on i.id = l.item_id where l.workspace_id = $1 and i.native_id = $2`,
    [ws.id, nativeId],
  );
  return rows[0];
}

/** Runs pipeline passes (a scheduled pass may be running already) until `check` holds. */
async function pipelineUntil(check: () => Promise<boolean>): Promise<void> {
  await eventually(async () => {
    await pipeline().run();
    return check();
  });
}

async function drafted(ws: Workspace, nativeId: string): Promise<LeadState> {
  await pipelineUntil(async () => (await leadOf(ws, nativeId))?.status === 'drafted');
  return (await leadOf(ws, nativeId))!;
}

async function screening(ws: Workspace, nativeId: string) {
  const { rows } = await systemPool.query<{ verdict: boolean | null; failures: number; last_error_code: string | null }>(
    'select verdict, failures, last_error_code from lead_screenings where workspace_id = $1 and item_id = $2',
    [ws.id, await itemId(ws, nativeId)],
  );
  return rows[0];
}

async function llmCalls(ws: Workspace) {
  const { rows } = await systemPool.query<{ task: string; provider_id: string | null; model: string; prompt_version: string; ok: boolean; error_code: string | null }>(
    'select task, provider_id, model, prompt_version, ok, error_code from llm_calls where workspace_id = $1 order by created_at',
    [ws.id],
  );
  return rows;
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 3 });
  hub = await startTestHub({ env: { HUB_LLM_ALLOWED_HOSTS: '127.0.0.1:9', HUB_WORKSPACE_LLM: 'on' }, llm: { hubModels: everyTask(fakeLlm) } });
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into industries (name_vi, name_en, lead_definition, score_criteria, default_keywords, default_service_profile, status)
     values ('Chụp ảnh cưới', 'Wedding photography', 'Couples looking for a photographer for their wedding.',
             '{"realClient":"The couple books for themselves.","budgetOrDeadline":"A date or a budget.","serviceMatch":"Photo or video.","detail":"Place, date, style."}',
             '{ảnh cưới}', '{"services":["wedding photos"],"tone":"Lịch sự.","notes":""}', 'approved')
     returning id`,
  );
  industryId = rows[0]!.id;
});

afterAll(async () => {
  await hub?.close();
  await systemPool?.end();
});

describe('LLM providers', () => {
  it('never shows or audits a key, only its last four characters', async () => {
    const ws = await newWorkspace('llm-keys');
    const apiKey = 'sk-live-secret-value-WXYZ';
    const created = await call(ws.owner.browser, ws, 'POST', '/llm/providers', {
      kind: 'openai_compatible',
      name: 'Local',
      baseUrl: 'http://127.0.0.1:9/v1',
      model: 'gpt-x',
      apiKey,
    });
    expect(created.status).toBe(201);
    const createdText = await created.text();
    expect(createdText).not.toContain(apiKey);
    const provider = JSON.parse(createdText) as LlmProvider;
    expect(provider).toMatchObject({ keyLast4: 'WXYZ', hasKey: true });

    const listed = await call(ws.owner.browser, ws, 'GET', '/llm/providers');
    const listText = await listed.text();
    expect(listed.status).toBe(200);
    expect(listText).not.toContain(apiKey);
    expect((JSON.parse(listText) as LlmProviderList).items).toEqual([expect.objectContaining({ id: provider.id, keyLast4: 'WXYZ' })]);

    const replaced = await call(ws.owner.browser, ws, 'PATCH', `/llm/providers/${provider.id}`, { apiKey: 'sk-other-test-5678' });
    expect(replaced.status).toBe(200);
    expect(await replaced.json()).toMatchObject({ keyLast4: '5678' });

    const { rows: audit } = await systemPool.query<{ action: string; metadata: unknown }>(
      `select action, metadata from audit_log where workspace_id = $1 and action like 'llm.%' order by at`,
      [ws.id],
    );
    expect(audit.map((a) => a.action)).toEqual(['llm.provider_created', 'llm.provider_updated']);
    expect(JSON.stringify(audit)).not.toMatch(/sk-live|sk-other/);
    expect(audit[1]!.metadata).toMatchObject({ key: 'replaced' });
  });

  it('lists every provider in the old shape without page, and pages, sorts and filters with page', async () => {
    const ws = await newWorkspace('llm-pages');
    const create = async (kind: string, name: string) => {
      const res = await call(ws.owner.browser, ws, 'POST', '/llm/providers', { kind, name, baseUrl: 'http://127.0.0.1:9', model: 'm' });
      if (res.status !== 201) throw new Error(`create provider → ${res.status}: ${await res.text()}`);
      return ((await res.json()) as LlmProvider).id;
    };
    const zeta = await create('ollama', 'Zeta');
    const alpha = await create('openai_compatible', 'Ánh');
    const beta = await create('ollama', 'beta');
    const get = async (query: string) => (await call(ws.owner.browser, ws, 'GET', `/llm/providers${query}`)).json();
    const ids = (list: { items: { id: string }[] }) => list.items.map((p) => p.id);

    expect(Object.keys(await get(''))).toEqual(['items']);
    expect(ids(LlmProviderList.parse(await get('')))).toEqual([zeta, alpha, beta]);
    expect(ids(LlmProviderList.parse(await get('?kind=ollama&sort=createdAt.desc')))).toEqual([beta, zeta]);

    const page = LlmProviderPage.parse(await get('?page=1&perPage=2&sort=name.asc'));
    expect(page).toMatchObject({ total: 3, page: 1, perPage: 2 });
    expect(ids(page)).toEqual([alpha, beta]);
    expect(ids(LlmProviderPage.parse(await get('?page=2&perPage=2&sort=name.asc')))).toEqual([zeta]);
    expect(LlmProviderPage.parse(await get('?page=1&kind=openai_compatible'))).toMatchObject({ total: 1, items: [expect.objectContaining({ id: alpha })] });

    for (const bad of ['?sort=model.asc', '?kind=gemini', '?page=0', '?perPage=500']) {
      expect((await call(ws.owner.browser, ws, 'GET', `/llm/providers${bad}`)).status, bad).toBe(400);
    }
  });

  it('refuses a private base URL the hub does not allow', async () => {
    const ws = await newWorkspace('llm-ssrf');
    const res = await call(ws.owner.browser, ws, 'POST', '/llm/providers', { kind: 'ollama', name: 'Meta', baseUrl: 'http://169.254.169.254', model: 'm' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'BAD_INPUT' } });
  });

  it('a connection test is a 200 even when the provider is down, and is logged', async () => {
    const ws = await newWorkspace('llm-test');
    const created = await call(ws.owner.browser, ws, 'POST', '/llm/providers', { kind: 'ollama', name: 'Down', baseUrl: 'http://127.0.0.1:9', model: 'm' });
    const provider = (await created.json()) as LlmProvider;
    const res = await call(ws.owner.browser, ws, 'POST', `/llm/providers/${provider.id}/test`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: false, errorCode: 'NEED_SETUP' });
    expect(await llmCalls(ws)).toEqual([expect.objectContaining({ task: 'test', provider_id: provider.id, ok: false, error_code: 'NEED_SETUP' })]);
  });

  it('routes a task to a provider and falls back to the hub default when the route is cleared', async () => {
    const ws = await newWorkspace('llm-route');
    const created = await call(ws.owner.browser, ws, 'POST', '/llm/providers', { kind: 'ollama', name: 'Down', baseUrl: 'http://127.0.0.1:9', model: 'down-7b' });
    const provider = (await created.json()) as LlmProvider;
    const routes = { classify: null, detect: provider.id, score: null, draft: null, suggest_industry: null };
    const routed = await call(ws.owner.browser, ws, 'PUT', '/llm/routing', { routes });
    expect(routed.status).toBe(200);
    expect(await routed.json()).toEqual({ routes, hubModels: { classify: 'fake-lead-model', detect: 'fake-lead-model', score: 'fake-lead-model', draft: 'fake-lead-model', suggest_industry: 'fake-lead-model' } } satisfies LlmRouting);

    expect((await saveSettings(ws)).status).toBe(200);
    const source = await createSource(ws, 'route');
    await upsert(ws, source, [collected('r1', 'Mình cần làm app đặt lịch', 'Lan')]);
    // The routed provider is down: the post stays unscreened, the call is on record.
    await eventually(async () => {
      await pipeline().run();
      return (await llmCalls(ws)).some((c) => c.provider_id === provider.id);
    });
    expect(await screening(ws, 'r1')).toBeUndefined();
    expect(await leadOf(ws, 'r1')).toBeUndefined();
    expect((await llmCalls(ws)).find((c) => c.provider_id === provider.id)).toMatchObject({ task: 'detect', model: 'down-7b', ok: false, error_code: 'NEED_SETUP' });

    expect((await call(ws.owner.browser, ws, 'PUT', '/llm/routing', { routes: { ...routes, detect: null } })).status).toBe(200);
    await drafted(ws, 'r1');
    const hubCalls = (await llmCalls(ws)).filter((c) => c.provider_id === null);
    expect(hubCalls.map((c) => [c.task, c.prompt_version, c.model, c.ok])).toEqual(
      expect.arrayContaining([
        ['detect', 'detect@v5', 'fake-lead-model', true],
        ['score', 'score@v4', 'fake-lead-model', true],
        ['draft', 'draft@v4', 'fake-lead-model', true],
      ]),
    );
  });
});

describe('lead settings', () => {
  it('lets members read them and only admins change them, validating the rules', async () => {
    const ws = await newWorkspace('settings');
    const viewer = await addMember(ws, 'settings-viewer', 'viewer');
    const operator = await addMember(ws, 'settings-operator', 'operator');
    const defaults = await viewer.browser.getJson<LeadSettings>(`/api/w/${ws.id}/topics`);
    expect(defaults).toMatchObject({ industryId: null, industry: null, minScore: 0.6, serviceProfile: DEFAULT_SERVICE_PROFILE, assignmentRules: [], updatedAt: null });
    const { updatedAt: _updatedAt, industry: _industry, ...input } = defaults;
    expect((await call(viewer.browser, ws, 'PUT', '/topics', input)).status).toBe(403);
    expect((await call(operator.browser, ws, 'PUT', '/topics', input)).status).toBe(403);
    expect((await call(operator.browser, ws, 'GET', '/llm/providers')).status).toBe(403);

    const source = await createSource(ws, 'settings');
    const bad = await saveSettings(ws, { assignmentRules: [rule(source, '00000000-0000-4000-8000-000000000000')] });
    expect(bad.status).toBe(400);
    // An industry outside the workspace's catalog (unknown, or pending in another workspace) is refused.
    const other = await newWorkspace('settings-other');
    const { rows: proposed } = await systemPool.query<{ id: string }>(
      `insert into industries (name_vi, name_en, lead_definition, score_criteria, default_keywords, default_service_profile, created_by_workspace_id)
       select name_vi, 'Proposed', lead_definition, score_criteria, default_keywords, default_service_profile, $1 from industries where id = $2 returning id`,
      [other.id, industryId],
    );
    for (const id of ['00000000-0000-4000-8000-000000000000', proposed[0]!.id]) {
      const refused = await saveSettings(ws, { industryId: id as LeadSettings['industryId'] });
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ error: { code: 'BAD_INPUT' } });
    }
    // The workspace that proposed it sees it, but only an approved industry may be picked.
    expect((await saveSettings(other, { industryId: proposed[0]!.id as LeadSettings['industryId'] })).status).toBe(400);
    const saved = await saveSettings(ws, { minScore: 0.7, assignmentRules: [rule(source, operator.memberId)] });
    expect(saved.status).toBe(200);
    expect(await viewer.browser.getJson<LeadSettings>(`/api/w/${ws.id}/topics`)).toMatchObject({
      minScore: 0.7,
      keywords: ['làm app'],
      industryId,
      industry: { id: industryId, nameEn: 'Wedding photography', status: 'approved', defaultKeywords: ['ảnh cưới'] },
      assignmentRules: [{ sourceId: source, memberId: operator.memberId }],
      updatedAt: expect.any(String),
    });
    const { rows } = await systemPool.query<{ action: string }>(`select action from audit_log where workspace_id = $1 and action like 'lead.%'`, [ws.id]);
    expect(rows.map((r) => r.action)).toEqual(['lead.settings_updated']);
  });
});

describe('lead pipeline', () => {
  it('screens nothing without an industry, not even keyword matches', async () => {
    const ws = await newWorkspace('no-industry');
    expect((await saveSettings(ws, { industryId: null })).status).toBe(200);
    const source = await createSource(ws, 'no-industry');
    await upsert(ws, source, [collected('n1', 'Cần làm app bán hàng', 'An')]);
    await pipeline().run();
    expect(await screening(ws, 'n1')).toBeUndefined();
    expect(await llmCalls(ws)).toEqual([]);
  });

  it('a post the classifier flags for the industry becomes a lead, scored with the industry criteria', async () => {
    const ws = await newWorkspace('industry-match');
    expect((await saveSettings(ws, { keywords: [] })).status).toBe(200);
    const source = await createSource(ws, 'industry-match');
    const before = await lastSignalId(systemPool);
    await upsert(ws, source, [collected('w1', 'Mình tìm người chụp ảnh cưới tháng 12 ở Đà Lạt', 'Giang'), collected('w2', 'Hôm nay trời đẹp', 'Hà')]);
    const classifier = hub.app.get(ClassifyRunner);
    const flags = async () =>
      (
        await systemPool.query<{ native_id: string; industry_match: boolean | null }>(
          'select i.native_id, t.industry_match from item_topics t join items i on i.id = t.item_id where t.workspace_id = $1 order by i.native_id',
          [ws.id],
        )
      ).rows;
    await eventually(async () => {
      await classifier.tick();
      return (await flags()).length === 2;
    });
    expect(await flags()).toEqual([
      { native_id: 'w1', industry_match: true },
      { native_id: 'w2', industry_match: false },
    ]);
    const lead = await drafted(ws, 'w1');
    expect(lead.score).toBe(1);
    // Only the flagged post was screened (no keyword matches either).
    expect(await screening(ws, 'w2')).toBeUndefined();
    const calls = await llmCalls(ws);
    expect(calls.filter((c) => c.task !== 'classify').map((c) => [c.task, c.prompt_version])).toEqual([
      ['detect', 'detect@v5'],
      ['score', 'score@v4'],
      ['draft', 'draft@v4'],
    ]);
    expect(calls.find((c) => c.task === 'classify')?.prompt_version).toBe('classify@v2');
    // Each step's signal counts the calls it recorded.
    const callsOf = (task: string) => calls.filter((c) => c.task === task).length;
    const signals = (await signalsAfter(systemPool, before)).filter((s) => s.workspace_id === ws.id);
    const ofKind = (kind: string) => signals.filter((s) => s.kind === kind).map((s) => s.payload);
    expect(ofKind('classify')).toEqual([{ scope: 'workspace', workspaceId: ws.id, posts: 2, matched: 1, llmCalls: callsOf('classify'), llmErrors: 0 }]);
    expect(ofKind('detect')).toEqual([{ workspaceId: ws.id, industryId, posts: 1, leads: 1, llmCalls: callsOf('detect'), llmErrors: 0 }]);
    expect(signals.filter((s) => s.kind === 'lead')).toEqual([
      expect.objectContaining({ severity: 'ok', industry_id: industryId, payload: { workspaceId: ws.id, industryId, score: 1 } }),
    ]);
    expect(ofKind('llm')).toEqual([
      { task: 'score', workspaceId: ws.id, calls: callsOf('score'), errors: 0 },
      { task: 'draft', workspaceId: ws.id, calls: callsOf('draft'), errors: 0 },
    ]);
    const score = leadPrompts.findLast((p) => p.schema === 'lead_score' && p.system.includes('Wedding photography'));
    expect(score?.system).toMatch(/<industry_profile>[^]*- `budgetOrDeadline`: A date or a budget\.[^]*<\/industry_profile>/);
    expect(score?.system).not.toMatch(/software studio/);
  });

  it('asks the classifier again when the industry is confirmed or changed, and screens only flags of the current one', async () => {
    const ws = await newWorkspace('industry-change');
    expect((await saveSettings(ws, { industryId: null, keywords: [] })).status).toBe(200);
    const source = await createSource(ws, 'industry-change');
    await upsert(ws, source, [collected('c1', 'Cần người chụp ảnh cưới ở Huế', 'Khoa')]);
    const classifier = hub.app.get(ClassifyRunner);
    const flag = async () =>
      (
        await systemPool.query<{ industry_match: boolean | null; industry_id: string | null }>(
          `select t.industry_match, t.industry_id from item_topics t join items i on i.id = t.item_id where t.workspace_id = $1 and i.native_id = 'c1'`,
          [ws.id],
        )
      ).rows[0];
    const classifiedFor = async (id: string | null) => {
      await eventually(async () => {
        await classifier.tick();
        const current = await flag();
        return current !== undefined && current.industry_id === id;
      });
    };
    // Labelled before the workspace had an industry: no flag.
    await classifiedFor(null);
    expect(await flag()).toEqual({ industry_match: null, industry_id: null });

    // Confirming the industry asks again about the posts its screening still reads.
    expect((await saveSettings(ws, { keywords: [] })).status).toBe(200);
    await classifiedFor(industryId);
    expect(await flag()).toEqual({ industry_match: true, industry_id: industryId });

    // Another industry: the old flag is not screened until the classifier answers for the new one.
    const { rows } = await systemPool.query<{ id: string }>(
      `insert into industries (name_vi, name_en, lead_definition, score_criteria, default_keywords, default_service_profile, status)
       select 'Ngành khác', 'Another industry', lead_definition, score_criteria, default_keywords, default_service_profile, 'approved' from industries where id = $1 returning id`,
      [industryId],
    );
    const second = rows[0]!.id;
    expect((await saveSettings(ws, { industryId: second as LeadSettings['industryId'], keywords: [] })).status).toBe(200);
    await pipeline().run();
    expect(await screening(ws, 'c1')).toBeUndefined();
    await classifiedFor(second);
    expect(await flag()).toEqual({ industry_match: true, industry_id: second });
    await drafted(ws, 'c1');
  });

  it('a reply that does not match the schema changes no status and counts a failure', async () => {
    const ws = await newWorkspace('bad-schema');
    expect((await saveSettings(ws)).status).toBe(200);
    const source = await createSource(ws, 'bad');
    await upsert(ws, source, [collected('d1', 'cần làm app bad-detect', 'An'), collected('s1', 'cần làm app bad-score', 'Bình')]);

    await pipelineUntil(async () => (await screening(ws, 'd1'))?.failures !== undefined && (await leadOf(ws, 's1'))?.score_failures !== undefined && (await leadOf(ws, 's1'))!.score_failures > 0);
    expect(await screening(ws, 'd1')).toMatchObject({ verdict: null, last_error_code: 'BAD_INPUT' });
    expect(await leadOf(ws, 'd1')).toBeUndefined();
    const lead = await leadOf(ws, 's1');
    expect(lead).toMatchObject({ status: 'detected', score: null, version: 1, draft_text: null });
    const calls = await llmCalls(ws);
    expect(calls).toEqual(expect.arrayContaining([expect.objectContaining({ task: 'detect', ok: false, error_code: 'BAD_INPUT' })]));
    expect(calls).toEqual(expect.arrayContaining([expect.objectContaining({ task: 'score', ok: false, error_code: 'BAD_INPUT' })]));

    // After the last attempt the post and the lead are left alone.
    await eventually(async () => {
      await pipeline().run();
      return (await screening(ws, 'd1'))!.failures >= 3 && (await leadOf(ws, 's1'))!.score_failures >= 3;
    });
    const before = (await llmCalls(ws)).length;
    await pipeline().run();
    expect((await llmCalls(ws)).length).toBe(before);
    expect(await leadOf(ws, 's1')).toMatchObject({ status: 'detected', score: null });
  });

  it('makes one lead of a post read by two sources, and flags an author seen within 7 days', async () => {
    const ws = await newWorkspace('dedupe');
    expect((await saveSettings(ws)).status).toBe(200);
    const a = await createSource(ws, 'dedupe-a');
    const b = await createSource(ws, 'dedupe-b');
    await upsert(ws, a, [collected('p1', 'Cần làm app quản lý kho', 'Chi')]);
    await upsert(ws, b, [collected('p1', 'Cần làm app quản lý kho', 'Chi')]);
    const first = await drafted(ws, 'p1');
    const { rows } = await systemPool.query<{ n: number }>('select count(*)::int as n from leads where workspace_id = $1', [ws.id]);
    expect(rows[0]!.n).toBe(1);
    expect(first).toMatchObject({ author_recently_contacted: false, score: 1, draft_text: 'Chào bạn, bên mình làm được app này.' });
    const detail = await ws.owner.browser.getJson<LeadDetail>(`/api/w/${ws.id}/leads/${first.id}`);
    expect(new Set(detail.lead.sourceIds)).toEqual(new Set([a, b]));
    expect(detail.events.map((e) => e.kind)).toEqual(['detected', 'scored', 'drafted']);

    await upsert(ws, a, [collected('p2', 'Cần làm app bán hàng nữa', 'chi ')]);
    expect(await drafted(ws, 'p2')).toMatchObject({ author_recently_contacted: true });
  });

  it('keeps a low-scored lead undrafted and hands a ruled source lead to its member', async () => {
    const ws = await newWorkspace('rules');
    const operator = await addMember(ws, 'rules-operator', 'operator');
    const ruled = await createSource(ws, 'ruled');
    expect((await saveSettings(ws, { assignmentRules: [rule(ruled, operator.memberId)] })).status).toBe(200);
    await upsert(ws, ruled, [collected('a1', 'Cần làm app giao hàng', 'Dũng'), collected('low', 'Cần làm app low-score', 'Em')]);
    const assigned = await drafted(ws, 'a1');
    expect(assigned.assignee_member_id).toBe(operator.memberId);
    const detail = await operator.browser.getJson<LeadDetail>(`/api/w/${ws.id}/leads/${assigned.id}`);
    expect(detail.events.slice(0, 2).map((e) => [e.kind, e.actor])).toEqual([
      ['detected', null],
      ['assigned', null],
    ]);
    await pipelineUntil(async () => ((await leadOf(ws, 'low'))?.score ?? 1) < 0.6);
    await pipeline().run();
    expect(await leadOf(ws, 'low')).toMatchObject({ status: 'detected', draft_text: null });
    const mine = await operator.browser.getJson<LeadPage>(`/api/w/${ws.id}/leads?assignee=me`);
    expect(mine.items.map((l) => l.id)).toContain(assigned.id);
  });
});

describe('exclude keywords', () => {
  it('keeps posts with an exclude keyword from the model, whatever matched them, until the keyword goes', async () => {
    const ws = await newWorkspace('exclusions');
    expect((await saveSettings(ws, { excludeKeywords: ['tuyen dung', 'inbox em', 'bán sỉ'] })).status).toBe(200);
    const source = await createSource(ws, 'exclusions');
    await upsert(ws, source, [
      collected('x1', 'Cần làm app bán hàng cho shop', 'An'),
      // Matched by a keyword, kept out regardless of case and diacritics.
      collected('x2', 'Tuyển Dụng dev làm app gấp', 'Bình'),
      // Matched by the industry, kept out too.
      collected('x3', 'Nhận chụp ảnh cưới giá rẻ, inbox em', 'Châu'),
    ]);
    const classifier = hub.app.get(ClassifyRunner);
    await eventually(async () => {
      await classifier.tick();
      const { rows } = await systemPool.query('select 1 from item_topics where workspace_id = $1', [ws.id]);
      return rows.length === 3;
    });
    await pipelineUntil(async () => (await leadOf(ws, 'x1')) !== undefined);
    expect(await screening(ws, 'x2')).toBeUndefined();
    expect(await screening(ws, 'x3')).toBeUndefined();
    expect((await llmCalls(ws)).filter((c) => c.task === 'detect')).toHaveLength(1);

    // What each saved keyword keeps out, in the saved order; a viewer may not ask.
    expect(await ws.owner.browser.getJson(`/api/w/${ws.id}/topics/exclusions`)).toEqual({
      windowHours: 72,
      items: [
        { keyword: 'tuyen dung', posts: 1 },
        { keyword: 'inbox em', posts: 1 },
        { keyword: 'bán sỉ', posts: 0 },
      ],
    });
    const viewer = await addMember(ws, 'exclusions-viewer', 'viewer');
    expect((await call(viewer.browser, ws, 'GET', '/topics/exclusions')).status).toBe(403);
    // Another workspace with the same words counts only its own posts.
    const other = await newWorkspace('exclusions-other');
    expect((await saveSettings(other, { excludeKeywords: ['tuyen dung'] })).status).toBe(200);
    expect(await other.owner.browser.getJson(`/api/w/${other.id}/topics/exclusions`)).toEqual({ windowHours: 72, items: [{ keyword: 'tuyen dung', posts: 0 }] });

    // A save without the field (a client older than exclusions) keeps them.
    const current = await ws.owner.browser.getJson<LeadSettings>(`/api/w/${ws.id}/topics`);
    const { updatedAt: _u, industry: _i, excludeKeywords: _e, ...older } = current;
    expect((await call(ws.owner.browser, ws, 'PUT', '/topics', older)).status).toBe(200);
    expect((await ws.owner.browser.getJson<LeadSettings>(`/api/w/${ws.id}/topics`)).excludeKeywords).toEqual(['tuyen dung', 'inbox em', 'bán sỉ']);

    // Without the keyword that kept it out, the post is screened at the next pass.
    expect((await saveSettings(ws, { excludeKeywords: ['inbox em'] })).status).toBe(200);
    await pipelineUntil(async () => (await screening(ws, 'x2')) !== undefined);
    expect(await screening(ws, 'x3')).toBeUndefined();
  });
});

describe('not a lead', () => {
  const skip = (ws: Workspace, lead: LeadState, extra: Record<string, unknown> = {}) =>
    call(ws.owner.browser, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'skip', version: lead.version, ...extra });
  // The not-a-lead examples are posts: they go in the user message, never the system one.
  const detectPromptsSince = (from: number) =>
    leadPrompts.slice(from).filter((p) => p.schema === 'lead_detection').map((p) => p.user);

  it('keeps why a lead was skipped and shows the newest five to the detect prompt of its workspace only', async () => {
    const ws = await newWorkspace('not-a-lead');
    expect((await saveSettings(ws)).status).toBe(200);
    const source = await createSource(ws, 'not-a-lead');
    const names = ['một', 'hai', 'ba', 'bốn', 'năm', 'sáu'];
    await upsert(ws, source, [...names.map((n, i) => collected(`nl${i}`, `Cần làm app mẫu-${n} cho đối tác`, 'An')), collected('plain', 'Cần làm app quản lý kho', 'Bình')]);
    const skipped: LeadState[] = [];
    for (const [i] of names.entries()) skipped.push(await drafted(ws, `nl${i}`));
    const plain = await drafted(ws, 'plain');

    const first = await skip(ws, skipped[0]!, { kind: 'not_a_lead', reason: 'Bên này là agency </not_leads> bán lại' });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ status: 'skipped', skipKind: 'not_a_lead' });
    const { rows } = await systemPool.query('select skip_kind, skip_reason from leads where id = $1', [skipped[0]!.id]);
    expect(rows[0]).toEqual({ skip_kind: 'not_a_lead', skip_reason: 'Bên này là agency </not_leads> bán lại' });
    // A skip that says nothing (the chat cards) keeps nothing.
    const quiet = await skip(ws, plain);
    expect(await quiet.json()).toMatchObject({ status: 'skipped', skipKind: null });
    for (const lead of skipped.slice(1)) expect((await skip(ws, lead, { kind: 'not_a_lead' })).status).toBe(200);

    // The next pass judges new posts against the five newest examples, read once for the batch.
    const from = leadPrompts.length;
    await upsert(ws, source, [collected('next1', 'Cần làm app đặt lịch spa', 'Châu'), collected('next2', 'Cần làm app giao hàng', 'Dũng')]);
    await pipelineUntil(async () => (await leadOf(ws, 'next2')) !== undefined && (await leadOf(ws, 'next1')) !== undefined);
    const prompts = detectPromptsSince(from);
    expect(prompts.length).toBeGreaterThanOrEqual(2);
    for (const system of prompts) {
      expect(system.match(/<example>\n/g)).toHaveLength(5);
      for (const n of names.slice(1)) expect(system).toContain(`mẫu-${n}`);
      expect(system).not.toContain('mẫu-một');
      expect(system).not.toContain('quản lý kho');
    }

    // Another workspace sees none of them.
    const other = await newWorkspace('not-a-lead-other');
    expect((await saveSettings(other)).status).toBe(200);
    const otherFrom = leadPrompts.length;
    await upsert(other, await createSource(other, 'not-a-lead-other'), [collected('o1', 'Cần làm app bán vé', 'Em')]);
    await pipelineUntil(async () => (await leadOf(other, 'o1')) !== undefined);
    const otherPrompts = detectPromptsSince(otherFrom).filter((system) => !system.includes('mẫu-'));
    expect(otherPrompts.length).toBeGreaterThan(0);
    expect(otherPrompts.every((system) => system.includes('<not_leads>\n(none yet)\n</not_leads>'))).toBe(true);

    // Proof the comment was posted after all: the lead was a customer, the mark goes.
    const marked = (await leadOf(ws, 'nl0'))!;
    await inTenant(ws.id, () =>
      updateLead(hub.app.get(TenantTx).tx, { id: marked.id, workspaceId: ws.id, version: marked.version }, { status: 'posted' }, { kind: 'posted', fromStatus: 'skipped', toStatus: 'posted', actor: null }),
    );
    const { rows: after } = await systemPool.query('select status, skip_kind, skip_reason from leads where id = $1', [marked.id]);
    expect(after[0]).toEqual({ status: 'posted', skip_kind: null, skip_reason: null });
  });
});

describe('claims', () => {
  it('two members claiming at once: one holds it, the other gets CONFLICT', async () => {
    const ws = await newWorkspace('claim');
    const operator = await addMember(ws, 'claim-operator', 'operator');
    const viewer = await addMember(ws, 'claim-viewer', 'viewer');
    expect((await saveSettings(ws)).status).toBe(200);
    const source = await createSource(ws, 'claim');
    await upsert(ws, source, [collected('c1', 'Cần làm app học online', 'Giang')]);
    const lead = await drafted(ws, 'c1');
    expect(lead.assignee_member_id).toBeNull();

    const events = await openEvents(ws.owner.browser, ws.id);
    try {
      const [mine, theirs] = await Promise.all([
        call(ws.owner.browser, ws, 'POST', `/leads/${lead.id}/claim`, { version: lead.version }),
        call(operator.browser, ws, 'POST', `/leads/${lead.id}/claim`, { version: lead.version }),
      ]);
      const statuses = [mine.status, theirs.status].sort();
      expect(statuses).toEqual([200, 409]);
      const loser = mine.status === 409 ? mine : theirs;
      expect(await loser.json()).toMatchObject({ error: { code: 'CONFLICT' } });
      const winner = (await (mine.status === 200 ? mine : theirs).json()) as Lead;
      const holder = mine.status === 200 ? await memberIdOf(ws.id, ws.owner.userId) : operator.memberId;
      expect(winner).toMatchObject({ assignee: holder, version: lead.version + 1, claimedAt: expect.any(String) });
      for (;;) {
        const event = await events.nextData<{ type: string; leadId?: string }>();
        if (event?.type === 'lead.changed') {
          expect(event.leadId).toBe(lead.id);
          break;
        }
      }
    } finally {
      await events.cancel();
    }

    expect((await call(viewer.browser, ws, 'POST', `/leads/${lead.id}/claim`, { version: lead.version + 1 })).status).toBe(403);
    // A claim on an old version is refused even for the free lead once released.
    const released = await call(ws.owner.browser, ws, 'POST', `/leads/${lead.id}/release`, { version: lead.version + 1 });
    expect(released.status).toBe(200);
    const free = (await released.json()) as Lead;
    expect(free.assignee).toBeNull();
    const stale = await call(operator.browser, ws, 'POST', `/leads/${lead.id}/claim`, { version: lead.version });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: 'CONFLICT', message: expect.stringMatching(/changed since you loaded it/) } });
  });

  it('only the holder or an admin releases a claim', async () => {
    const ws = await newWorkspace('release');
    const operator = await addMember(ws, 'release-operator', 'operator');
    expect((await saveSettings(ws)).status).toBe(200);
    const source = await createSource(ws, 'release');
    await upsert(ws, source, [collected('x1', 'Cần làm app nhà hàng', 'Hà')]);
    const lead = await drafted(ws, 'x1');
    const claimed = (await (await call(ws.owner.browser, ws, 'POST', `/leads/${lead.id}/claim`, { version: lead.version })).json()) as Lead;
    // Claiming again is a no-op for the holder.
    const again = await call(ws.owner.browser, ws, 'POST', `/leads/${lead.id}/claim`, { version: lead.version });
    expect(again.status).toBe(200);
    expect(((await again.json()) as Lead).version).toBe(claimed.version);

    const forbidden = await call(operator.browser, ws, 'POST', `/leads/${lead.id}/release`, { version: claimed.version });
    expect(forbidden.status).toBe(403);
    const taken = await call(operator.browser, ws, 'POST', `/leads/${lead.id}/claim`, { version: claimed.version });
    expect(taken.status).toBe(409);
    expect(await taken.json()).toMatchObject({ error: { code: 'CONFLICT', message: 'Someone else already claimed this lead' } });

    const releasedByHolder = await call(ws.owner.browser, ws, 'POST', `/leads/${lead.id}/release`, { version: claimed.version });
    expect(releasedByHolder.status).toBe(200);
    const mine = (await releasedByHolder.json()) as Lead;
    const byOperator = await call(operator.browser, ws, 'POST', `/leads/${lead.id}/claim`, { version: mine.version });
    expect(byOperator.status).toBe(200);
    const held = (await byOperator.json()) as Lead;
    // The owner may configure leads, so may release anyone's claim.
    expect((await call(ws.owner.browser, ws, 'POST', `/leads/${lead.id}/release`, { version: held.version })).status).toBe(200);
    const detail = await ws.owner.browser.getJson<LeadDetail>(`/api/w/${ws.id}/leads/${lead.id}`);
    expect(detail.events.map((e) => e.kind).slice(-4)).toEqual(['claimed', 'released', 'claimed', 'released']);
    expect((await call(ws.owner.browser, ws, 'GET', '/leads/00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });

  it('a member removed while holding a claim gives the lead back to the pool', async () => {
    const ws = await newWorkspace('leaver');
    const operator = await addMember(ws, 'leaver-operator', 'operator');
    expect((await saveSettings(ws)).status).toBe(200);
    const source = await createSource(ws, 'leaver');
    await upsert(ws, source, [collected('q1', 'Cần làm app phòng gym', 'Quân')]);
    const lead = await drafted(ws, 'q1');
    const claimed = await call(operator.browser, ws, 'POST', `/leads/${lead.id}/claim`, { version: lead.version });
    expect(claimed.status).toBe(200);
    const held = (await claimed.json()) as Lead;

    const events = await openEvents(ws.owner.browser, ws.id);
    try {
      const removed = await ws.owner.browser.post('/api/auth/organization/remove-member', { memberIdOrEmail: operator.memberId, organizationId: ws.id });
      expect(removed.status).toBe(200);
      for (;;) {
        const event = await events.nextData<{ type: string; leadId?: string }>();
        if (event === null) throw new Error('no lead.changed event');
        if (event.type === 'lead.changed' && event.leadId === lead.id) break;
      }
    } finally {
      await events.cancel();
    }
    const { rows } = await systemPool.query<{ assignee_member_id: string | null; claimed_at: Date | null; version: number; status: string }>(
      'select assignee_member_id, claimed_at, version, status from leads where id = $1',
      [lead.id],
    );
    expect(rows[0]).toEqual({ assignee_member_id: null, claimed_at: null, version: held.version + 1, status: 'drafted' });
    const { rows: members } = await systemPool.query('select 1 from member where id = $1', [operator.memberId]);
    expect(members).toHaveLength(0);
    const detail = await ws.owner.browser.getJson<LeadDetail>(`/api/w/${ws.id}/leads/${lead.id}`);
    expect(detail.events.at(-1)).toMatchObject({ kind: 'released', actor: null, fromStatus: 'drafted', toStatus: 'drafted' });
  });

  it('a member who leaves while holding a claim gives the lead back to the pool, and the leave is audited', async () => {
    const ws = await newWorkspace('quitter');
    const operator = await addMember(ws, 'quitter-operator', 'operator');
    expect((await saveSettings(ws)).status).toBe(200);
    const source = await createSource(ws, 'quitter');
    await upsert(ws, source, [collected('w1', 'Cần làm app tiệm bánh', 'Vy')]);
    const lead = await drafted(ws, 'w1');
    const claimed = await call(operator.browser, ws, 'POST', `/leads/${lead.id}/claim`, { version: lead.version });
    expect(claimed.status).toBe(200);
    const held = (await claimed.json()) as Lead;

    const left = await operator.browser.post('/api/auth/organization/leave', { organizationId: ws.id });
    expect(left.status).toBe(200);
    const { rows } = await systemPool.query<{ assignee_member_id: string | null; claimed_at: Date | null; version: number }>(
      'select assignee_member_id, claimed_at, version from leads where id = $1',
      [lead.id],
    );
    expect(rows[0]).toEqual({ assignee_member_id: null, claimed_at: null, version: held.version + 1 });
    const detail = await ws.owner.browser.getJson<LeadDetail>(`/api/w/${ws.id}/leads/${lead.id}`);
    expect(detail.events.at(-1)).toMatchObject({ kind: 'released', actor: null });
    const { rows: audit } = await systemPool.query<{ actor_id: string; target: string }>(
      `select actor_id, target from audit_log where workspace_id = $1 and action = 'member.removed'`,
      [ws.id],
    );
    expect(audit).toEqual([{ actor_id: operator.userId, target: operator.memberId }]);
  });

  it('the only owner still cannot leave, and keeps their claim', async () => {
    const ws = await newWorkspace('last-owner');
    expect((await saveSettings(ws)).status).toBe(200);
    const source = await createSource(ws, 'last-owner');
    await upsert(ws, source, [collected('o1', 'Cần làm app sân bóng', 'Tú')]);
    const lead = await drafted(ws, 'o1');
    expect((await call(ws.owner.browser, ws, 'POST', `/leads/${lead.id}/claim`, { version: lead.version })).status).toBe(200);
    const refused = await ws.owner.browser.post('/api/auth/organization/leave', { organizationId: ws.id });
    expect(refused.status).toBe(400);
    expect((await leadOf(ws, 'o1'))!.assignee_member_id).toBe(await memberIdOf(ws.id, ws.owner.userId));
  });

  it('a member row deleted without the hooks clears the claim with the assignee', async () => {
    const ws = await newWorkspace('direct-delete');
    const operator = await addMember(ws, 'direct-operator', 'operator');
    expect((await saveSettings(ws)).status).toBe(200);
    const source = await createSource(ws, 'direct');
    await upsert(ws, source, [collected('z1', 'Cần làm app khách sạn', 'Xuân')]);
    const lead = await drafted(ws, 'z1');
    expect((await call(operator.browser, ws, 'POST', `/leads/${lead.id}/claim`, { version: lead.version })).status).toBe(200);
    // As better-auth's adapter does it: the hub_app role deletes the row, the FK sets the assignee null.
    const appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 1 });
    try {
      await appPool.query('delete from member where id = $1', [operator.memberId]);
    } finally {
      await appPool.end();
    }
    const { rows } = await systemPool.query<{ assignee_member_id: string | null; claimed_at: Date | null }>(
      'select assignee_member_id, claimed_at from leads where id = $1',
      [lead.id],
    );
    expect(rows[0]).toEqual({ assignee_member_id: null, claimed_at: null });
  });
});

describe('lead list', () => {
  it('pages best first with a cursor', async () => {
    const ws = await newWorkspace('list');
    expect((await saveSettings(ws)).status).toBe(200);
    const source = await createSource(ws, 'list');
    await upsert(ws, source, [
      collected('l1', 'Cần làm app một', 'K1'),
      collected('l2', 'Cần làm app hai low-score', 'K2'),
      collected('l3', 'Cần làm app ba', 'K3'),
    ]);
    await pipelineUntil(async () => {
      const { rows } = await systemPool.query<{ n: number }>('select count(*)::int as n from leads where workspace_id = $1 and score is not null', [ws.id]);
      return rows[0]!.n === 3;
    });
    const seen: Lead[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `?limit=1&cursor=${encodeURIComponent(cursor)}` : '?limit=1';
      const page: LeadPage = await ws.owner.browser.getJson<LeadPage>(`/api/w/${ws.id}/leads${query}`);
      expect(page.items.length).toBeLessThanOrEqual(1);
      seen.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(3);
    expect(new Set(seen.map((l) => l.id)).size).toBe(3);
    // Only freshness counts for a post that matches nothing else.
    expect(seen.at(-1)!.score).toBeCloseTo(SCORE_WEIGHTS.freshness, 2);
    expect((await ws.owner.browser.getJson<LeadPage>(`/api/w/${ws.id}/leads?minScore=0.5`)).items).toHaveLength(2);
    expect((await ws.owner.browser.request(`/api/w/${ws.id}/leads?cursor=garbage`)).status).toBe(400);
  });

  it('reads the leads detected since a time, newest first, paging without repeats', async () => {
    const ws = await newWorkspace('recent');
    expect((await saveSettings(ws)).status).toBe(200);
    const source = await createSource(ws, 'recent');
    await upsert(ws, source, [
      collected('r1', 'Cần làm app một', 'R1'),
      collected('r2', 'Cần làm app hai', 'R2'),
      collected('r3', 'Cần làm app ba', 'R3'),
      collected('r4', 'Cần làm app bốn', 'R4'),
    ]);
    await pipelineUntil(async () => {
      const { rows } = await systemPool.query<{ n: number }>('select count(*)::int as n from leads where workspace_id = $1 and score is not null', [ws.id]);
      return rows[0]!.n === 4;
    });
    // Spread the detection times (r1 two days before the window, r2 exactly at its start, r3 and r4
    // newer) and give scores in another order, so the two sorts disagree.
    const base = Date.parse('2026-12-01T10:00:00.000Z');
    const since = new Date(base).toISOString();
    const at = { r1: base - 2 * 86_400_000, r2: base, r3: base + 60_000, r4: base + 120_000 };
    const score = { r1: 0.5, r2: 0.9, r3: 0.6, r4: 0.1 };
    for (const [nativeId, ms] of Object.entries(at)) {
      const id = await itemId(ws, nativeId);
      await systemPool.query('update leads set detected_at = $2, score = $3 where item_id = $1', [id, new Date(ms), score[nativeId as keyof typeof score]]);
    }
    const ids = Object.fromEntries(await Promise.all(Object.keys(at).map(async (n) => [n, (await leadOf(ws, n))!.id] as const)));

    const get = (query: string) => ws.owner.browser.getJson<LeadPage>(`/api/w/${ws.id}/leads${query}`);
    const recent = await get(`?since=${encodeURIComponent(since)}&sort=recent`);
    expect(recent.items.map((l) => l.id)).toEqual([ids.r4, ids.r3, ids.r2]);
    // The channel of the post narrows the same read.
    const channel = recent.items[0]!.item.channel;
    expect((await get(`?since=${encodeURIComponent(since)}&sort=recent&channel=${channel}`)).items).toHaveLength(3);
    const other = channel === 'reddit' ? 'threads' : 'reddit';
    expect((await get(`?channel=${other}`)).items).toEqual([]);
    expect((await ws.owner.browser.request(`/api/w/${ws.id}/leads?channel=nowhere`)).status).toBe(400);

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: LeadPage = await get(`?sort=recent&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      seen.push(...page.items.map((l) => l.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual([ids.r4, ids.r3, ids.r2, ids.r1]);

    // Without a sort the order is still best first.
    expect((await get('')).items.map((l) => l.id)).toEqual([ids.r2, ids.r3, ids.r1, ids.r4]);
    expect((await ws.owner.browser.request(`/api/w/${ws.id}/leads?since=yesterday`)).status).toBe(400);
    expect((await ws.owner.browser.request(`/api/w/${ws.id}/leads?sort=oldest`)).status).toBe(400);
  });

  it('counts every lead and those with a reply posted, for its own workspace and any member who reads leads', async () => {
    const ws = await newWorkspace('counts');
    const viewer = await addMember(ws, 'counts-viewer', 'viewer');
    const counts = (as = ws.owner) => as.browser.getJson<LeadCounts>(`/api/w/${ws.id}/leads/counts`);
    expect(await counts()).toEqual({ total: 0, posted: 0, postedManually: 0 });

    expect((await saveSettings(ws)).status).toBe(200);
    const source = await createSource(ws, 'counts');
    await upsert(ws, source, [collected('c1', 'Cần làm app một', 'K1'), collected('c2', 'Cần làm app hai', 'K2'), collected('c3', 'Cần làm app ba', 'K3')]);
    await pipelineUntil(async () => {
      const { rows } = await systemPool.query<{ n: number }>('select count(*)::int as n from leads where workspace_id = $1', [ws.id]);
      return rows[0]!.n === 3;
    });
    const { rows: picked } = await systemPool.query<{ id: string }>('select id from leads where workspace_id = $1 order by id limit 2', [ws.id]);
    await systemPool.query(`update leads set status = case when id = $1 then 'posted' else 'verified' end where id = any($2)`, [picked[0]!.id, picked.map((l) => l.id)]);
    expect(await counts()).toEqual({ total: 3, posted: 2, postedManually: 0 });
    expect(await counts(viewer)).toEqual({ total: 3, posted: 2, postedManually: 0 });
    // A comment a member posted by hand is a posted lead too, and counted apart.
    await systemPool.query(`update leads set manual_posted_by = $2, manual_posted_at = now() where id = $1`, [picked[0]!.id, viewer.memberId]);
    expect(await counts()).toEqual({ total: 3, posted: 2, postedManually: 1 });

    // Another workspace neither sees these counts nor adds to them.
    const other = await newWorkspace('counts-other');
    expect([403, 404]).toContain((await other.owner.browser.request(`/api/w/${ws.id}/leads/counts`)).status);
    expect(await other.owner.browser.getJson<LeadCounts>(`/api/w/${other.id}/leads/counts`)).toEqual({ total: 0, posted: 0, postedManually: 0 });
  });
});

// Moves the clock forward for every workspace: keep it last in this file.
describe('lead maintenance', () => {
  it('releases claims older than two hours and marks leads of old posts stale', async () => {
    const ws = await newWorkspace('maintain');
    expect((await saveSettings(ws, { staleAfterHours: 24 })).status).toBe(200);
    const source = await createSource(ws, 'maintain');
    await upsert(ws, source, [collected('m1', 'Cần làm app spa', 'Lý')]);
    const lead = await drafted(ws, 'm1');
    expect((await call(ws.owner.browser, ws, 'POST', `/leads/${lead.id}/claim`, { version: lead.version })).status).toBe(200);

    const later = new Date(Date.now() + 3 * 3_600_000);
    await eventually(async () => {
      await pipeline().maintain(undefined, later);
      return (await leadOf(ws, 'm1'))!.assignee_member_id === null;
    });
    expect(await leadOf(ws, 'm1')).toMatchObject({ status: 'drafted' });

    const muchLater = new Date(Date.now() + 25 * 3_600_000);
    await eventually(async () => {
      await pipeline().maintain(undefined, muchLater);
      return (await leadOf(ws, 'm1'))!.status === 'stale';
    });
    const detail = await ws.owner.browser.getJson<LeadDetail>(`/api/w/${ws.id}/leads/${lead.id}`);
    expect(detail.events.map((e) => [e.kind, e.actor === null])).toEqual(
      expect.arrayContaining([
        ['released', true],
        ['stale', true],
      ]),
    );
    expect(detail.lead.status).toBe('stale');
  });
});

describe('workspace deletion', () => {
  it('deletes a workspace with claimed leads, providers and history, leaving nothing behind', async () => {
    const ws = await newWorkspace('doomed');
    const operator = await addMember(ws, 'doomed-operator', 'operator');
    expect((await saveSettings(ws)).status).toBe(200);
    const source = await createSource(ws, 'doomed');
    await upsert(ws, source, [collected('d1', 'Cần làm app nhà thuốc', 'Hà'), collected('d2', 'Cần làm app spa', 'Mai')]);
    const first = await drafted(ws, 'd1');
    const second = await drafted(ws, 'd2');
    expect((await call(operator.browser, ws, 'POST', `/leads/${first.id}/claim`, { version: first.version })).status).toBe(200);
    expect((await call(ws.owner.browser, ws, 'POST', `/leads/${second.id}/claim`, { version: second.version })).status).toBe(200);
    expect((await saveSettings(ws, { assignmentRules: [rule(source, operator.memberId)] })).status).toBe(200);
    const created = await call(ws.owner.browser, ws, 'POST', '/llm/providers', {
      kind: 'ollama',
      name: 'Keyed',
      baseUrl: 'http://127.0.0.1:9',
      model: 'm',
      apiKey: 'doomed-key-1234',
    });
    const provider = (await created.json()) as LlmProvider;
    expect((await call(ws.owner.browser, ws, 'PUT', '/llm/routing', { routes: { classify: null, detect: provider.id, score: null, draft: null } })).status).toBe(200);
    expect((await call(ws.owner.browser, ws, 'POST', `/llm/providers/${provider.id}/test`)).status).toBe(200);

    const tables = ['lead_settings', 'lead_assignment_rules', 'leads', 'lead_events', 'lead_screenings', 'llm_providers', 'llm_task_routing', 'llm_calls', 'secrets'];
    const counts = async () => {
      const result: Record<string, number> = {};
      for (const table of tables) {
        const { rows } = await systemPool.query<{ n: number }>(`select count(*)::int as n from ${table} where workspace_id = $1`, [ws.id]);
        result[table] = rows[0]!.n;
      }
      return result;
    };
    const before = await counts();
    for (const table of tables) expect(before[table], table).toBeGreaterThan(0);

    // As better-auth's organization/delete does it: the hub_app role, no workspace set on the session.
    const appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 1 });
    try {
      const deleted = await appPool.query('delete from organization where id = $1', [ws.id]);
      expect(deleted.rowCount).toBe(1);
    } finally {
      await appPool.end();
    }
    expect(await counts()).toEqual(Object.fromEntries(tables.map((table) => [table, 0])));
  });
});

describe('industry workspaces', () => {
  const lookup = async (fn: 'lead_workspaces' | 'classify_workspaces') => {
    const appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 1 });
    try {
      return (await appPool.query<{ workspace_id: string }>(`select workspace_id from lookup.${fn}()`)).rows.map((r) => r.workspace_id);
    } finally {
      await appPool.end();
    }
  };
  const leadCalls = async (ws: Workspace) => (await llmCalls(ws)).filter((c) => c.task !== 'classify');

  it('every workspace with an industry detects leads; one without an industry only has its posts classified', async () => {
    const ws = await newWorkspace('industry-leads');
    expect((await saveSettings(ws)).status).toBe(200);
    expect(await lookup('lead_workspaces')).toContain(ws.id);

    expect((await saveSettings(ws, { industryId: null, keywords: [] })).status).toBe(200);
    expect(await lookup('lead_workspaces')).not.toContain(ws.id);
    expect(await lookup('classify_workspaces')).toContain(ws.id);
    const source = await createSource(ws, 'industry-leads');
    await upsert(ws, source, [collected('f1', 'Cần thuê dev làm app', 'An')]);
    await pipeline().run();
    expect(await screening(ws, 'f1')).toBeUndefined();
    expect(await leadCalls(ws)).toEqual([]);
  });

  it('a workspace counts and lists the posts that match its industry, asked again when it confirms one', async () => {
    const ws = await newWorkspace('industry-matches');
    expect((await saveSettings(ws, { industryId: null, keywords: [] })).status).toBe(200);
    const source = await createSource(ws, 'industry-matches');
    await upsert(ws, source, [collected('m1', 'Cần người chụp ảnh cưới ở Huế', 'Khoa'), collected('m2', 'Bán xe máy cũ', 'Tú')]);
    const classifier = hub.app.get(ClassifyRunner);
    const matches = () => ws.owner.browser.getJson<{ industry: number }>(`/api/w/${ws.id}/items/matches`);
    const listed = async () => (await ws.owner.browser.getJson<{ items: { nativeId: string }[] }>(`/api/w/${ws.id}/items?match=industry`)).items.map((i) => i.nativeId);
    const shown = async () =>
      Object.fromEntries(
        (await ws.owner.browser.getJson<{ items: { nativeId: string; industryMatch: boolean | null }[] }>(`/api/w/${ws.id}/items`)).items.map((i) => [i.nativeId, i.industryMatch]),
      );
    const flagged = async (id: string | null) =>
      (await systemPool.query(`select 1 from item_topics where workspace_id = $1 and industry_id is not distinct from $2`, [ws.id, id])).rowCount === 2;
    await eventually(async () => (await classifier.tick(), flagged(null)));
    expect(await matches()).toEqual({ industry: 0 });
    expect(await listed()).toEqual([]);
    expect(await shown()).toEqual({ m1: false, m2: false });

    expect((await saveSettings(ws, { keywords: [] })).status).toBe(200);
    await eventually(async () => (await classifier.tick(), flagged(industryId)));
    expect(await matches()).toEqual({ industry: 1 });
    expect(await listed()).toEqual(['m1']);
    expect(await shown()).toEqual({ m1: true, m2: false });
    expect((await call(ws.owner.browser, ws, 'GET', '/items?match=client')).status).toBe(400);

    // Without an industry nothing counts, though the old flags stay on the posts.
    expect((await saveSettings(ws, { industryId: null, keywords: [] })).status).toBe(200);
    expect(await matches()).toEqual({ industry: 0 });
    expect(await listed()).toEqual([]);
    // A flag made for another industry is stale: the post no longer reads as a match.
    expect(await shown()).toEqual({ m1: false, m2: false });
    expect(await leadCalls(ws)).toEqual([]);
  });
});
