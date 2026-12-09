import type { SourceId } from '@gomfeed/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { CREATED_INDUSTRY_ID, INDUSTRY, INDUSTRY_PROPOSAL, LEAD_SETTINGS } from '@/test/fixtures/settings';
import { SOURCE_ID, SOURCE_LIST } from '@/test/fixtures/sources';
import { TEST_WORKSPACE_ID } from '@/test/workspace';

import { NO_PROGRESS, type OnboardingDraft, saveOnboarding, SaveOnboardingError, type SaveTarget, serviceProfileOf } from './save-onboarding';

const WS = TEST_WORKSPACE_ID;
const COMPANY = { name: 'Xưởng App Việt', summary: 'Làm app theo yêu cầu.', services: ['App di động'], area: 'TP.HCM', customers: ['Chủ shop'] };
/** The sources the fake hub adds from the suggestion as it saves the settings of an industry with no catalog. */
const ADDED: readonly string[] = [SOURCE_ID.threadsWebsite, SOURCE_ID.blueskyHiring];
const BEFORE = SOURCE_LIST.items.filter((source) => !ADDED.includes(source.id)).map((source) => source.id);

const draft = (patch: Partial<OnboardingDraft> = {}): OnboardingDraft => ({
  industry: { kind: 'match', id: INDUSTRY.id },
  keywords: ['làm app', 'làm app', 'thuê dev'],
  excludeKeywords: ['tuyển dev', 'tuyển dev', 'bên em nhận'],
  company: COMPANY,
  siteUrl: 'https://xuongapp.example.com/',
  ...patch,
});

/**
 * The fake hub, where saving the settings adds the sources in `adds`, and `failOn` fails once; it
 * holds the user's drafted industry unless `stale`.
 */
function hub(failOn?: { method: string; path: string }, adds: readonly string[] = ADDED, stale = false) {
  const base = createFakeFetcher();
  let failed = false;
  let saved = false;
  return vi.fn<HubFetcher>(async (path, init) => {
    const method = init?.method ?? 'GET';
    if (failOn && !failed && method === failOn.method && path.includes(failOn.path)) {
      failed = true;
      return Response.json({ error: { code: 'BUSY', message: 'down' } }, { status: 503 });
    }
    if (method === 'POST' && path === '/me/industries/drafted') {
      return stale ? Response.json({ error: { code: 'BAD_INPUT', message: 'ask for a suggestion again' } }, { status: 409 }) : new Response(null, { status: 204 });
    }
    if (method === 'GET' && path.endsWith('/sources')) {
      return Response.json({ ...SOURCE_LIST, items: SOURCE_LIST.items.filter((source) => !adds.includes(source.id) || saved) });
    }
    const answer = await base(path, init);
    if (method === 'PUT' && path.endsWith('/topics') && answer.ok) saved = true;
    return answer;
  });
}

/** The wizard in the test workspace, with its settings as loaded. */
const inWorkspace = (current = LEAD_SETTINGS): SaveTarget => ({ kind: 'workspace', ws: WS, current });

/** The wizard before any workspace: `create` answers the test workspace, failing first when `fail` says so. */
function newWorkspace(fail = false) {
  let failed = !fail;
  const create = vi.fn(async () => {
    if (!failed) {
      failed = true;
      throw new Error('auth down');
    }
    return WS as string;
  });
  const target: SaveTarget = { kind: 'new', workspace: { name: 'Acme', timezone: 'Asia/Ho_Chi_Minh' }, create };
  return { create, target };
}

const writes = (fetcher: ReturnType<typeof hub>) =>
  fetcher.mock.calls
    .filter(([, init]) => (init?.method ?? 'GET') !== 'GET')
    .map(([path, init]) => ({ method: init?.method, path: path.replace(`/w/${WS}`, ''), body: JSON.parse(String(init?.body ?? 'null')) as unknown }));

describe('saveOnboarding', () => {
  it('saves the settings and writes no source: it answers the ones the hub added from the suggestion', async () => {
    const fetcher = hub();
    const ids = await saveOnboarding(fetcher, inWorkspace(), draft());
    expect(ids).toEqual({ ws: WS, sourceIds: ADDED });
    const sent = writes(fetcher);
    expect(sent.map((w) => `${w.method} ${w.path}`)).toEqual(['PUT /topics']);
    expect(sent[0]?.body).toMatchObject({
      industryId: INDUSTRY.id,
      keywords: ['làm app', 'thuê dev'],
      excludeKeywords: ['tuyển dev', 'bên em nhận'],
      siteUrl: 'https://xuongapp.example.com/',
      minScore: LEAD_SETTINGS.minScore,
      assignmentRules: LEAD_SETTINGS.assignmentRules,
      serviceProfile: { services: ['App di động'], tone: LEAD_SETTINGS.serviceProfile.tone },
    });
  });

  it('answers no source when the industry has a catalog: the system reads for the workspace, and switches nothing on', async () => {
    const fetcher = hub(undefined, []);
    const ids = await saveOnboarding(fetcher, inWorkspace(), draft());
    expect(ids.sourceIds).toEqual([]);
    expect(writes(fetcher).map((w) => `${w.method} ${w.path}`)).toEqual(['PUT /topics']);
  });

  it('creates a proposed industry first and saves the settings the hub answered with, under its id', async () => {
    const fetcher = hub();
    // The rules loaded before the industry existed name a source its assignment may have removed.
    const loaded = { ...LEAD_SETTINGS, assignmentRules: [{ ...LEAD_SETTINGS.assignmentRules[0]!, sourceId: SOURCE_ID.threadsWebsite as SourceId }] };
    await saveOnboarding(fetcher, inWorkspace(loaded), draft({ industry: { kind: 'proposal', profile: INDUSTRY_PROPOSAL } }));
    const sent = writes(fetcher);
    expect(sent.map((w) => `${w.method} ${w.path}`)).toEqual(['POST /industries', 'PUT /topics']);
    expect(sent[1]?.body).toMatchObject({ industryId: CREATED_INDUSTRY_ID, assignmentRules: LEAD_SETTINGS.assignmentRules });
  });

  it('stops at the failing step and, on retry, saves the latest settings without making the industry again', async () => {
    const fetcher = hub({ method: 'PUT', path: '/topics' });
    const proposal = draft({ industry: { kind: 'proposal', profile: INDUSTRY_PROPOSAL } });
    const failure = await saveOnboarding(fetcher, inWorkspace(), proposal).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SaveOnboardingError);
    const { step, progress } = failure as SaveOnboardingError;
    expect(step).toBe('settings');
    expect(progress).toMatchObject({ industryId: CREATED_INDUSTRY_ID, settings: { industryId: CREATED_INDUSTRY_ID }, sourcesBefore: BEFORE });

    fetcher.mockClear();
    const edited = { ...proposal, keywords: ['sửa sau lỗi'] };
    const ids = await saveOnboarding(fetcher, inWorkspace(), edited, progress);
    expect(ids.sourceIds).toEqual(ADDED);
    expect(writes(fetcher).map((w) => `${w.method} ${w.path}`)).toEqual(['PUT /topics']);
    expect(writes(fetcher)[0]!.body).toMatchObject({ industryId: CREATED_INDUSTRY_ID, keywords: ['sửa sau lỗi'] });
  });

  it('tells the added sources from the list read before the first try, so a retry after a lost answer still names them', async () => {
    const fetcher = hub();
    // A try whose settings saved on the hub though the answer never came back.
    await saveOnboarding(fetcher, inWorkspace(), draft());
    expect((await saveOnboarding(fetcher, inWorkspace(), draft())).sourceIds).toEqual([]);
    expect((await saveOnboarding(fetcher, inWorkspace(), draft(), { ...NO_PROGRESS, sourcesBefore: BEFORE })).sourceIds).toEqual(ADDED);
  });

  it('reports a failed settings save as that step, with nothing made', async () => {
    const fetcher = hub({ method: 'PUT', path: '/topics' });
    const failure = (await saveOnboarding(fetcher, inWorkspace(), draft()).catch((error: unknown) => error)) as SaveOnboardingError;
    expect(failure.step).toBe('settings');
    expect(failure.progress).toEqual({ ...NO_PROGRESS, sourcesBefore: BEFORE });
  });

  it('creates a new workspace first, then saves into it with the settings it was provisioned with', async () => {
    const fetcher = hub();
    const { create, target } = newWorkspace();
    const saved = await saveOnboarding(fetcher, target, draft());
    expect(saved).toEqual({ ws: WS, sourceIds: ADDED });
    expect(create).toHaveBeenCalledExactlyOnceWith({ name: 'Acme', timezone: 'Asia/Ho_Chi_Minh' });
    expect(fetcher.mock.calls.some(([path, init]) => path === `/w/${WS}/topics` && (init?.method ?? 'GET') === 'GET')).toBe(true);
    expect(writes(fetcher)[0]?.body).toMatchObject({ industryId: INDUSTRY.id, minScore: LEAD_SETTINGS.minScore });
  });

  it('reports a workspace that could not be created as that step, and a retry creates it once', async () => {
    const fetcher = hub();
    const { create, target } = newWorkspace(true);
    const failure = (await saveOnboarding(fetcher, target, draft()).catch((error: unknown) => error)) as SaveOnboardingError;
    expect(failure.step).toBe('workspace');
    expect(failure.progress).toEqual(NO_PROGRESS);
    expect(writes(fetcher)).toEqual([]);
    await saveOnboarding(fetcher, target, draft(), failure.progress);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('does not create the workspace again when a later step failed', async () => {
    const fetcher = hub({ method: 'POST', path: `/w/${WS}/industries` });
    const { create, target } = newWorkspace();
    const proposal = draft({ industry: { kind: 'proposal', profile: INDUSTRY_PROPOSAL } });
    const failure = (await saveOnboarding(fetcher, target, proposal).catch((error: unknown) => error)) as SaveOnboardingError;
    expect(failure.step).toBe('industry');
    expect(failure.progress.workspaceId).toBe(WS);

    const saved = await saveOnboarding(fetcher, target, proposal, failure.progress);
    expect(saved.ws).toBe(WS);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('creates no workspace when the hub no longer holds the drafted industry', async () => {
    const fetcher = hub(undefined, [], true);
    const { create, target } = newWorkspace();
    const proposal = draft({ industry: { kind: 'proposal', profile: INDUSTRY_PROPOSAL } });
    const failure = (await saveOnboarding(fetcher, target, proposal).catch((error: unknown) => error)) as SaveOnboardingError;
    expect(failure.step).toBe('industry');
    expect(failure.progress).toEqual(NO_PROGRESS);
    expect(create).not.toHaveBeenCalled();
    expect(writes(fetcher).map((w) => w.path)).toEqual(['/me/industries/drafted']);
  });
});

describe('serviceProfileOf', () => {
  it('takes the services and area of the card, writes the business into empty notes, and keeps the rest the workspace wrote', () => {
    const empty = serviceProfileOf(COMPANY, { services: [], area: '', tone: 'Ngắn gọn.', notes: '' });
    expect(empty).toEqual({
      services: ['App di động'],
      area: 'TP.HCM',
      tone: 'Ngắn gọn.',
      notes: 'Doanh nghiệp: Xưởng App Việt. Làm app theo yêu cầu. Khách hàng: Chủ shop.',
    });
    expect(serviceProfileOf({ ...COMPANY, services: [], area: '' }, { services: ['Web'], area: 'Hà Nội', tone: 'x', notes: 'Của tôi' })).toEqual({
      services: ['Web'],
      area: 'Hà Nội',
      tone: 'x',
      notes: 'Của tôi',
    });
  });
});
