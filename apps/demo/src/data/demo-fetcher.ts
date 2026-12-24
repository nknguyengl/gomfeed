import { CreateSourceInput, LeadSettingsInput, type Lead, SourceId, type SourceRun, SourceRunList, UpdateSourceInput } from '@gomfeed/contracts';

import { createDataFetcher, type FakeRoute, fail, json, parsed } from '@/data/fake/data-fetcher';
import type { HubFetcher } from '@/data/hub/fetcher';

import { sampleId } from './ids';
import type { SampleHub } from './sample-hub';

/** How long an approved reply waits before the demo shows it as posted. */
export const POST_AFTER_MS = 4000;
/** How long Run now reads before it ends with nothing new. */
export const RUN_FOR_MS = 3000;

export interface DemoEvents {
  /** The visitor's write was taken; what it dated is as new as this moment. */
  onWritten: () => void;
  /** The visitor approved a reply: nothing is posted anywhere, and they are told so. */
  onApproved: () => void;
  /** Data changed after the write that asked for it was answered: the screens read again. */
  onChanged: () => void;
  /** A screen asked for something the demo leaves out. */
  onUnsupported: () => void;
}

const noContent = () => new Response(null, { status: 204 });
const noSource = () => fail(404, 'NOT_FOUND', 'No source with this id.');

/** A write answers the same whatever the state forced on reads; the demo forces none. */
const write = (method: NonNullable<FakeRoute['method']>, path: string, answer: FakeRoute['full']): FakeRoute => ({ method, path, full: answer, empty: answer });

/**
 * The hub of the demo: the sample workspace in the page's memory, with every write of the four
 * screens. Nothing leaves the page, whatever the path: one the demo leaves out is refused.
 */
export function createDemoFetcher(hub: SampleHub, events: DemoEvents): HubFetcher {
  const { data } = hub;
  let created = 0;
  const now = () => new Date().toISOString();
  const nextId = (kind: string) => sampleId(kind, 0xf000 + ++created);

  const patchSource = (id: string, patch: Partial<(typeof data.sources.items)[number]>) => {
    data.sources = { ...data.sources, items: data.sources.items.map((source) => (source.id === id ? { ...source, ...patch } : source)) };
  };
  const sourceOf = (id: string) => data.sources.items.find((source) => source.id === id);
  const runsOf = (id: string) => data.sourceRuns.get(id)?.items ?? [];
  const setRuns = (id: string, items: SourceRun[]) => {
    data.sourceRuns = new Map(data.sourceRuns).set(id, { items });
  };

  /** Run now: the run shows as reading, then ends with nothing new. */
  const startRun = (id: string) => {
    const source = sourceOf(id);
    if (!source) return noSource();
    const reading: SourceRun = SourceRunList.parse({
      items: [{ id: nextId('4a'), startedAt: now(), finishedAt: null, jobId: null, fetched: 0, new: 0, updated: 0, errorCode: null, errorMessage: null, warnings: [] }],
    }).items[0]!;
    const before = runsOf(id);
    patchSource(id, { lastRun: reading, nextRunAt: null });
    setRuns(id, [reading, ...before]);
    setTimeout(() => {
      const source = sourceOf(id);
      if (!source) return;
      const done: SourceRun = { ...reading, finishedAt: now(), fetched: 12 };
      const next = new Date(Date.now() + source.everyMinutes * 60_000).toISOString();
      patchSource(id, { lastRun: done, nextRunAt: source.enabled ? next : null });
      setRuns(id, [done, ...before]);
      events.onChanged();
    }, RUN_FOR_MS);
    return json(202, { runId: reading.id });
  };

  const routes: FakeRoute[] = [
    write('POST', '/sources', (_id, _params, { body }) =>
      parsed(CreateSourceInput, body, (input) => {
        const same = data.sources.items.some((s) => s.channel === input.channel && s.action === input.action && JSON.stringify(s.params) === JSON.stringify(input.params));
        if (same) return fail(409, 'BAD_INPUT', 'This read already exists.');
        const id = SourceId.parse(nextId('50'));
        const at = now();
        const source = {
          ...input,
          id,
          socialAccountId: input.socialAccountId ?? null,
          label: input.label ?? null,
          enabled: true,
          nextRunAt: at,
          failCount: 0,
          emptyCount: 0,
          lastRun: null,
          itemCount: 0,
          createdAt: at,
        };
        data.sources = { ...data.sources, items: [...data.sources.items, source] };
        setRuns(id, []);
        return json(201, { id });
      }),
    ),
    write('PATCH', '/sources/:id', (id, _params, { body }) =>
      parsed(UpdateSourceInput, body, (patch) => {
        const source = sourceOf(id);
        if (!source) return noSource();
        // Turned on, it reads soon; turned off, it has no next read.
        const nextRunAt = patch.enabled === undefined ? source.nextRunAt : patch.enabled ? new Date(Date.now() + 60_000).toISOString() : null;
        patchSource(id, { ...(Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as Partial<typeof source>), nextRunAt });
        return noContent();
      }),
    ),
    write('DELETE', '/sources/:id', (id) => {
      if (!sourceOf(id)) return noSource();
      data.sources = { ...data.sources, items: data.sources.items.filter((source) => source.id !== id) };
      return noContent();
    }),
    write('POST', '/sources/:id/run', startRun),
    { path: '/topics', full: () => json(200, hub.settings), empty: () => json(200, hub.settings) },
    write('PUT', '/topics', (_id, _params, { body }) =>
      parsed(LeadSettingsInput, body, ({ excludeKeywords, siteUrl, language, ...input }) => {
        hub.settings = {
          ...hub.settings,
          ...input,
          excludeKeywords: excludeKeywords ?? hub.settings.excludeKeywords,
          siteUrl: siteUrl === undefined ? hub.settings.siteUrl : siteUrl,
          language: language ?? hub.settings.language,
          updatedAt: now(),
        };
        return json(200, hub.settings);
      }),
    ),
  ];

  const answer = createDataFetcher(data, now, {
    routes,
    unknown: (method, path) => {
      events.onUnsupported();
      return fail(404, 'NOT_FOUND', `The demo does not have ${method} ${path}`);
    },
  });

  /** Moves an approved lead along as the agent's report would, one event at a time. */
  const advance = (lead: Lead, status: 'dispatched' | 'posted', post: Partial<NonNullable<Lead['post']>>): Lead => {
    const at = now();
    const detail = data.leads.get(lead.id)!;
    const next: Lead = { ...lead, status, version: lead.version + 1, updatedAt: at, post: lead.post && { ...lead.post, ...post } };
    data.leads.set(lead.id, { lead: next, events: [...detail.events, { kind: status, fromStatus: lead.status, toStatus: status, actor: null, at }] });
    return next;
  };

  /** An approved reply waits for its turn like in the app, then reads as posted. No comment is written anywhere. */
  const queuePost = (approved: Lead): Lead => {
    const lead: Lead = {
      ...approved,
      post: { jobId: nextId('10b') as NonNullable<Lead['post']>['jobId'], attempt: (approved.post?.attempt ?? 0) + 1, state: 'scheduled', notBefore: now(), commentUrl: null, error: null },
    };
    data.leads.set(lead.id, { ...data.leads.get(lead.id)!, lead });
    setTimeout(() => {
      advance(advance(lead, 'dispatched', { state: 'posting' }), 'posted', { state: 'posted', commentUrl: `${lead.item.url}#tra-loi` });
      events.onChanged();
    }, POST_AFTER_MS);
    events.onApproved();
    return lead;
  };

  return async (path, init) => {
    const response = await answer(path, init);
    if (response.ok && init?.method && init.method !== 'GET') events.onWritten();
    if (!response.ok || init?.method !== 'POST' || !path.endsWith('/decide')) return response;
    const lead = (await response.json()) as Lead;
    return json(200, lead.status === 'approved' ? queuePost(lead) : lead);
  };
}
