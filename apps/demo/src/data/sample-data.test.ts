import { describe, expect, it, vi } from 'vitest';

import { listAccounts } from '@/data/hub/accounts';
import { listAgents } from '@/data/hub/agents';
import { getItemActivity, getItemMatchCount } from '@/data/hub/items';
import { getLead, getLeadCounts, listLeads } from '@/data/hub/leads';
import { getMe } from '@/data/hub/me';
import { listMembers } from '@/data/hub/members';
import { listPostAccounts } from '@/data/hub/post-accounts';
import { getUnseenReplies } from '@/data/hub/replies';
import { getSystemSourceSummary, listSourceRuns, listSources } from '@/data/hub/sources';
import { getLeadSettings } from '@/data/hub/topics';

import { createDemoFetcher } from './demo-fetcher';
import { DEMO_WORKSPACE_ID as WS } from './ids';
import { createSampleHub } from './sample-hub';
import { SAMPLE_LEAD_IDS } from './sample-leads';

const NOW = Date.UTC(2027, 2, 9, 7, 30);
const hub = createSampleHub(NOW);
const fetcher = createDemoFetcher(hub, { onWritten: vi.fn(), onApproved: vi.fn(), onChanged: vi.fn(), onUnsupported: vi.fn() });

/** Every string of the sample data, with the path it sits at. */
function strings(value: unknown, path = ''): [string, string][] {
  if (typeof value === 'string') return [[path, value]];
  if (value instanceof Map) return [...value].flatMap(([key, entry]) => strings(entry, `${path}.${String(key)}`));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, entry]) => strings(entry, `${path}.${key}`));
  return [];
}
const TEXTS = strings(hub);

describe('the sample data', () => {
  // The readers parse every answer with the schema the app reads the hub with.
  it('reads through the app’s own schemas', async () => {
    const reads = await Promise.all([
      getMe(fetcher),
      listMembers(fetcher, WS),
      listSources(fetcher, WS),
      getSystemSourceSummary(fetcher, WS),
      listAgents(fetcher, WS),
      listAccounts(fetcher, WS),
      listPostAccounts(fetcher, WS),
      getLeadCounts(fetcher, WS),
      listLeads(fetcher, WS, { limit: 100 }),
      getItemMatchCount(fetcher, WS),
      getItemActivity(fetcher, WS, new Date(NOW - 86_400_000).toISOString()),
      getUnseenReplies(fetcher, WS),
      getLeadSettings(fetcher, WS),
    ]);
    expect(reads.every(Boolean)).toBe(true);
    for (const source of (await listSources(fetcher, WS)).items) expect(await listSourceRuns(fetcher, WS, source.id)).toBeTruthy();
  });

  it('has every lead that gets a page of its own', async () => {
    expect([...hub.data.leads.keys()]).toEqual([...SAMPLE_LEAD_IDS]);
    for (const id of SAMPLE_LEAD_IDS) expect((await getLead(fetcher, WS, id)).lead.id).toBe(id);
  });

  it('is dated before the visit', () => {
    const dates = TEXTS.filter(([, text]) => /^\d{4}-\d{2}-\d{2}T/.test(text));
    const later = dates.filter(([path, text]) => Date.parse(text) > NOW && !/nextRunAt|notBefore/.test(path));
    expect(dates.length).toBeGreaterThan(100);
    expect(later).toEqual([]);
  });

  it('names only example domains', () => {
    const hosts = TEXTS.flatMap(([path, text]) => [...text.matchAll(/https?:\/\/([^/\s"')]+)/g)].map(([, host]) => [path, host!] as const));
    expect(hosts.length).toBeGreaterThan(20);
    expect(hosts.filter(([, host]) => !/(?:^|\.)example\.(?:com|org|net)$/.test(host))).toEqual([]);
    // A bare address without its scheme too: `ten-mien.vn` in a post would be somebody's site.
    const bare = TEXTS.flatMap(([, text]) => text.match(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|vn|io|app|shop|info|biz|me|link)\b/gi) ?? []);
    expect(bare.filter((name) => !/(?:^|\.)example\.(?:com|org|net)$/i.test(name))).toEqual([]);
  });

  it('holds no phone number and only example addresses', () => {
    // Digits as people type a phone number, spaces and dots between; ids and times are not prose.
    const prose = TEXTS.filter(([, text]) => !/^[0-9a-f]{8}-[0-9a-f-]+$|^\d{4}-\d{2}-\d{2}T/.test(text) && !/^https:/.test(text));
    expect(prose.filter(([, text]) => /(?:\+?84|\b0)[\s.-]?\d(?:[\s.-]?\d){7,9}\b/.test(text))).toEqual([]);
    const emails = TEXTS.flatMap(([, text]) => text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []);
    expect(emails.filter((email) => !/@(?:[\w-]+\.)*example\.(?:com|org|net)$/.test(email))).toEqual([]);
  });
});
