import { CHANNELS, HOT_SCORE, type Lead, type Source } from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';

import {
  DOCK_SIZE,
  blipPosition,
  BLIP_GAP,
  dockLeads,
  feedEvents,
  holderState,
  listening,
  MAX_ARRIVALS,
  MIN_SECTOR_DEG,
  newArrivals,
  nowFor,
  passesFilter,
  type RadarLead,
  activityHours,
  activityTotals,
  dustSpecks,
  latestLeads,
  listeningSources,
  MAX_DUST,
  radarLeads,
  QUIET_SECTOR_DEG,
  radarBlips,
  radarSectors,
  radarSummary,
  radarTag,
  radiusOf,
  RIM_PERCENT,
} from './radar-view';
import { LEADS } from '@/test/fixtures/leads';
import { SOURCE_LIST } from '@/test/fixtures/sources';
import { FIXTURE_NOW, ME, TEAMMATE } from '@/test/fixtures/workspace';

const SOURCES = SOURCE_LIST.items;
const MINUTE = 60_000;
const at = (minutesAgo: number) => new Date(FIXTURE_NOW - minutesAgo * MINUTE).toISOString();
const RADAR = radarLeads({ items: LEADS, nextCursor: null }, FIXTURE_NOW);

/** A copy of a radar lead with another id and detection time. */
const copy = (lead: RadarLead, id: string, minutesAgo: number): RadarLead => ({ ...lead, id: id as RadarLead['id'], detectedAt: at(minutesAgo) });

describe('radarLeads', () => {
  it('keeps scored leads of the last 24 hours that are not skipped or stale, newest first', () => {
    const { leads, more } = RADAR;
    expect(more).toBe(false);
    expect(leads.length).toBeGreaterThan(0);
    for (const lead of leads) {
      expect(lead.score).not.toBeNull();
      expect(['skipped', 'stale']).not.toContain(lead.status);
      expect(FIXTURE_NOW - Date.parse(lead.detectedAt)).toBeLessThanOrEqual(24 * 60 * MINUTE);
    }
    const times = leads.map((lead) => Date.parse(lead.detectedAt));
    expect(times).toEqual(times.toSorted((a, b) => b - a));
    const left = LEADS.filter((lead) => !leads.some((kept) => kept.id === lead.id));
    expect(left.some((lead) => lead.score === null)).toBe(true);
    expect(left.some((lead) => lead.status === 'skipped')).toBe(true);
    expect(left.some((lead) => FIXTURE_NOW - Date.parse(lead.detectedAt) > 24 * 60 * MINUTE)).toBe(true);
  });

  it('marks the count as a floor when the page has more', () => {
    expect(radarLeads({ items: LEADS, nextCursor: 'next' }, FIXTURE_NOW).more).toBe(true);
  });
});

describe('radarTag', () => {
  it('reads hot from the app-wide threshold, then a good match, then worth a look', () => {
    expect(radarTag(HOT_SCORE)).toBe('hot');
    expect(radarTag(0.74)).toBe('good');
    expect(radarTag(0.6)).toBe('good');
    expect(radarTag(0.59)).toBe('watch');
  });
});

describe('holderState', () => {
  it('tells an open lead from one the member holds and one that is taken', () => {
    expect(holderState({ assignee: null, status: 'detected' }, ME)).toBe('open');
    expect(holderState({ assignee: ME, status: 'drafted' }, ME)).toBe('mine');
    expect(holderState({ assignee: TEAMMATE, status: 'drafted' }, ME)).toBe('taken');
    expect(holderState({ assignee: null, status: 'posted' }, ME)).toBe('taken');
  });
});

describe('radarSectors', () => {
  const sum = (sectors: { from: number; to: number }[]) => sectors.reduce((total, s) => total + (s.to - s.from), 0);

  it('gives each channel with sources a slice that closes the circle, the listening ones first in channel order', () => {
    const sectors = radarSectors(SOURCES, []);
    const on = (channel: string) => SOURCES.some((s) => s.channel === channel && s.enabled);
    const known = CHANNELS.filter((c) => SOURCES.some((s) => s.channel === c));
    expect(sum(sectors)).toBeCloseTo(360);
    expect(sectors.map((s) => s.channel)).toEqual([...known.filter(on), ...known.filter((c) => !on(c))]);
    for (const s of sectors) expect(s.to - s.from).toBeGreaterThanOrEqual((s.quiet ? QUIET_SECTOR_DEG : MIN_SECTOR_DEG) - 1e-9);
    for (let i = 1; i < sectors.length; i += 1) expect(sectors[i]!.from).toBeCloseTo(sectors[i - 1]!.to);
  });

  it('weights slices by the sources that are on and keeps the floor for a small channel', () => {
    const many = Array.from({ length: 9 }, () => ({ channel: 'facebook' as const, enabled: true }));
    const sectors = radarSectors([...many, { channel: 'x', enabled: true }], []);
    expect(sectors.map((s) => [s.channel, Math.round(s.to - s.from)])).toEqual([
      ['facebook', 315],
      ['x', 45],
    ]);
  });

  it('closes the circle for every channel, keeping the floor or, past what 360° holds, an even share', () => {
    const sectors = radarSectors(CHANNELS.map((channel, i) => Array.from({ length: i * 4 + 1 }, () => ({ channel, enabled: true }))).flat(), []);
    expect(sectors).toHaveLength(CHANNELS.length);
    expect(sum(sectors)).toBeCloseTo(360);
    const floor = Math.min(MIN_SECTOR_DEG, 360 / CHANNELS.length);
    for (const s of sectors) expect(s.to - s.from).toBeGreaterThanOrEqual(floor - 1e-9);
  });

  it('keeps the full floor for a small channel among eight', () => {
    const eight = CHANNELS.slice(0, 8);
    const sectors = radarSectors(eight.map((channel, i) => Array.from({ length: i === 0 ? 30 : 1 }, () => ({ channel, enabled: true }))).flat(), []);
    expect(sum(sectors)).toBeCloseTo(360);
    for (const s of sectors) expect(s.to - s.from).toBeGreaterThanOrEqual(MIN_SECTOR_DEG - 1e-9);
  });

  it('leaves a channel with no source on a narrow slice at the end, unless it caught a lead', () => {
    const sources = [
      { channel: 'facebook' as const, enabled: true },
      { channel: 'threads' as const, enabled: false },
      { channel: 'reddit' as const, enabled: false },
      { channel: 'x' as const, enabled: true },
    ];
    expect(radarSectors(sources, []).map((s) => [s.channel, Math.round(s.to - s.from), s.quiet])).toEqual([
      ['facebook', 162, false],
      ['x', 162, false],
      ['threads', QUIET_SECTOR_DEG, true],
      ['reddit', QUIET_SECTOR_DEG, true],
    ]);
    const caught = radarSectors(sources, [{ item: { channel: 'reddit' } } as Pick<RadarLead, 'item'>]);
    expect(caught.map((s) => [s.channel, s.quiet])).toEqual([
      ['facebook', false],
      ['reddit', false],
      ['x', false],
      ['threads', true],
    ]);
  });

  it('shares the circle equally when nothing listens', () => {
    const sectors = radarSectors([{ channel: 'facebook', enabled: false }, { channel: 'x', enabled: false }], []);
    expect(sectors.map((s) => [s.channel, s.to - s.from, s.quiet])).toEqual([
      ['facebook', 180, true],
      ['x', 180, true],
    ]);
  });

  it('widens the slice of the channel that caught the leads of the day', () => {
    const quiet = radarSectors(SOURCES, []);
    const busy = Array.from({ length: 40 }, (_, i) => copy(RADAR.leads[0]!, `lead-${i}`, i));
    const channel = RADAR.leads[0]!.item.channel;
    const width = (sectors: typeof quiet) => {
      const s = sectors.find((sector) => sector.channel === channel)!;
      return s.to - s.from;
    };
    expect(width(radarSectors(SOURCES, busy))).toBeGreaterThan(width(quiet));
  });

  it('adds a channel that has leads but no source, and one channel takes the whole circle', () => {
    expect(radarSectors([], [LEADS[0]!]).map((s) => [s.channel, s.from, s.to])).toEqual([[LEADS[0]!.item.channel, 0, 360]]);
    expect(radarSectors([], [])).toEqual([]);
  });
});

describe('blipPosition', () => {
  const sectors = radarSectors(SOURCES, RADAR.leads);

  it('places a blip inside its channel slice and further out as it ages', () => {
    for (const lead of RADAR.leads) {
      const sector = sectors.find((s) => s.channel === lead.item.channel)!;
      const { angle, x, y } = blipPosition(lead, sectors, FIXTURE_NOW);
      const width = sector.to - sector.from;
      expect(angle).toBeGreaterThanOrEqual(sector.from + width * 0.12 - 1e-9);
      expect(angle).toBeLessThanOrEqual(sector.from + width * 0.88 + 1e-9);
      expect(Math.hypot(x - 50, y - 50)).toBeCloseTo(radiusOf(FIXTURE_NOW - Date.parse(lead.detectedAt)) * RIM_PERCENT);
    }
  });

  it('keeps the same angle across renders and moves only outward with time', () => {
    const lead = RADAR.leads[0]!;
    const now = blipPosition(lead, sectors, FIXTURE_NOW);
    const later = blipPosition(lead, sectors, FIXTURE_NOW + 60 * MINUTE);
    expect(later.angle).toBe(now.angle);
    expect(Math.hypot(later.x - 50, later.y - 50)).toBeGreaterThan(Math.hypot(now.x - 50, now.y - 50));
  });

  it('runs from a fifth of the rim just now to the rim at 24 hours', () => {
    expect(radiusOf(0)).toBeCloseTo(0.2);
    expect(radiusOf(24 * 60 * MINUTE)).toBeCloseTo(1);
    expect(radiusOf(48 * 60 * MINUTE)).toBeCloseTo(1);
  });
});

describe('radarBlips and dockLeads', () => {
  it('draws every lead, the ones that would overlap as one counted blip named by its oldest', () => {
    const sectors = radarSectors(SOURCES, RADAR.leads);
    const drawn = radarBlips(RADAR.leads, sectors, FIXTURE_NOW);
    expect(drawn.flatMap((blip) => blip.leads.map((lead) => lead.id)).toSorted()).toEqual(RADAR.leads.map((lead) => lead.id).toSorted());
    for (const [i, a] of drawn.entries()) {
      expect(a.id).toBe(a.leads.at(-1)!.id);
      for (const b of drawn.slice(i + 1)) if (a.channel === b.channel) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(BLIP_GAP);
    }
    // Leads caught at the same moment land in a handful of blips, not one per lead.
    const burst = Array.from({ length: 150 }, (_, i) => copy(RADAR.leads[0]!, `lead-${i}`, 0));
    const packed = radarBlips(burst, radarSectors(SOURCES, burst), FIXTURE_NOW);
    expect(packed.reduce((sum, blip) => sum + blip.leads.length, 0)).toBe(150);
    expect(packed.length).toBeLessThan(30);
    expect(packed.some((blip) => blip.leads.length > 1)).toBe(true);
  });

  it('fills the dock from the filtered leads, newest first', () => {
    const hot = dockLeads(RADAR.leads, { channel: null, hotOnly: true });
    expect(hot.length).toBeGreaterThan(0);
    expect(hot.every((lead) => lead.score >= HOT_SCORE)).toBe(true);
    const facebook = dockLeads(RADAR.leads, { channel: 'facebook', hotOnly: false });
    expect(facebook.every((lead) => lead.item.channel === 'facebook')).toBe(true);
    expect(dockLeads(RADAR.leads, { channel: null, hotOnly: false })).toEqual(RADAR.leads.slice(0, DOCK_SIZE));
    expect(passesFilter(RADAR.leads[0]!, { channel: 'bluesky', hotOnly: false })).toBe(RADAR.leads[0]!.item.channel === 'bluesky');
  });
});

describe('radarSummary', () => {
  it('counts the day, the open hot leads and the leads per channel', () => {
    const summary = radarSummary(RADAR, ME);
    expect(summary.day).toEqual({ count: RADAR.leads.length, more: false });
    expect(summary.hotOpen).toBe(RADAR.leads.filter((l) => l.score >= HOT_SCORE && l.assignee === null && ['detected', 'drafted', 'pending_approval'].includes(l.status)).length);
    const total = Object.values(summary.byChannel).reduce((a, b) => a + b, 0);
    expect(total).toBe(RADAR.leads.length);
  });
});

describe('listening', () => {
  const online = [{ status: 'online' as const }];
  const offline = [{ status: 'offline' as const }];
  const accountOnly = SOURCES.filter((s) => s.enabled && s.backend === 'account');

  it('is offline while the stream reconnects', () => {
    expect(listening('reconnecting', online, SOURCES).state).toBe('offline');
  });

  it('is idle with no enabled source, or account sources and no agent online', () => {
    expect(listening('live', online, [])).toMatchObject({ state: 'idle', reason: 'noSource', sources: 0 });
    expect(listening('live', offline, accountOnly)).toMatchObject({ state: 'idle', reason: 'noAgent' });
  });

  it('is live while the system reads for the industry, which needs no source of its own nor an agent', () => {
    const system = [
      { channel: 'facebook' as const, count: 6 },
      { channel: 'reddit' as const, count: 3 },
    ];
    expect(listening('live', online, [], system)).toEqual({ state: 'live', reason: null, sources: 9, channels: 2 });
    expect(listening('live', offline, accountOnly, system)).toMatchObject({ state: 'live', reason: null, sources: accountOnly.length + 9 });
    expect(listening('reconnecting', online, [], system).state).toBe('offline');
  });

  it('widens the slice of a channel the system reads', () => {
    const sectors = radarSectors([{ channel: 'x', enabled: true }], [], [{ channel: 'facebook', count: 3 }]);
    const width = (channel: string) => sectors.filter((s) => s.channel === channel).map((s) => s.to - s.from)[0];
    expect(width('facebook')).toBeGreaterThan(width('x')!);
  });

  it('is live and counts enabled sources and their channels', () => {
    const enabled = SOURCES.filter((s) => s.enabled);
    expect(listening('live', online, SOURCES)).toEqual({
      state: 'live',
      reason: null,
      sources: enabled.length,
      channels: new Set(enabled.map((s) => s.channel)).size,
    });
    const publicSource: Source = { ...accountOnly[0]!, backend: 'public' };
    expect(listening('connecting', offline, [publicSource]).state).toBe('live');
  });
});

describe('feedEvents', () => {
  it('mixes caught leads and source runs, newest first, up to the limit', () => {
    const events = feedEvents(RADAR.leads, SOURCES, FIXTURE_NOW, 9);
    expect(events).toHaveLength(9);
    expect(events.some((e) => e.kind === 'lead')).toBe(true);
    expect(events.some((e) => e.kind === 'run')).toBe(true);
    const times = events.map((e) => Date.parse(e.at));
    expect(times).toEqual(times.toSorted((a, b) => b - a));
  });
});

describe('feedEvents of one minute', () => {
  it('gives the leads caught in the same minute one row, and a lead alone its own', () => {
    const base = RADAR.leads[0]!;
    const burst = [copy(base, 'a', 30), copy(base, 'b', 30), copy(base, 'c', 30)];
    const alone = copy(base, 'd', 90);
    const events = feedEvents([...burst, alone], [], FIXTURE_NOW);
    expect(events.map((e) => (e.kind === 'leads' ? e.leads.map((lead) => lead.id) : e.kind === 'lead' ? e.lead.id : null))).toEqual([['a', 'b', 'c'], 'd']);
  });
});

describe('feedEvents window', () => {
  it('leaves out a run older than the radar 24 hours, as its row shows only the time', () => {
    const old = { ...SOURCES[0]!, lastRun: { ...SOURCES[0]!.lastRun!, startedAt: at(3 * 24 * 60), finishedAt: at(3 * 24 * 60 - 1) } };
    const events = feedEvents([], [old], FIXTURE_NOW);
    expect(events).toEqual([]);
  });
});

describe('nowFor', () => {
  it('never puts a lead caught after the last clock tick in the future', () => {
    expect(nowFor({ detectedAt: at(-0.3) }, FIXTURE_NOW)).toBe(Date.parse(at(-0.3)));
    expect(nowFor({ detectedAt: at(5) }, FIXTURE_NOW)).toBe(FIXTURE_NOW);
  });
});

describe('newArrivals', () => {
  const base = RADAR.leads[0]!;
  const fresh = [copy(base, 'a', 0.2), copy(base, 'b', 0.5), copy(base, 'c', 1), copy(base, 'd', 1.5)];

  it('plays only unseen leads detected in the last fifteen minutes, newest first and at most three', () => {
    const arrivals = newArrivals(new Set(['x']), [...fresh, copy(base, 'old', 30)], FIXTURE_NOW);
    expect(arrivals.map((l) => l.id)).toEqual(['a', 'b', 'c']);
    expect(arrivals).toHaveLength(MAX_ARRIVALS);
  });

  it('ignores leads already seen and old leads that come back after a reconnect', () => {
    expect(newArrivals(new Set(['a', 'b', 'c', 'd']), fresh, FIXTURE_NOW)).toEqual([]);
    expect(newArrivals(new Set(), [copy(base, 'resynced', 45)], FIXTURE_NOW)).toEqual([]);
  });
});

// Keeps the fixture honest: the tests above need a lead without a score and one past the window.
it('has fixtures that cover the radar cases', () => {
  const lead = (pick: (l: Lead) => boolean) => LEADS.some(pick);
  expect(lead((l) => l.score === null)).toBe(true);
  expect(lead((l) => FIXTURE_NOW - Date.parse(l.detectedAt) > 24 * 60 * MINUTE)).toBe(true);
});

describe('latestLeads', () => {
  it('keeps scored leads someone may still work, newest first, whatever their age', () => {
    const leads = latestLeads({ items: LEADS });
    expect(leads.length).toBeGreaterThan(0);
    for (const lead of leads) expect(lead.score).not.toBeNull();
    expect(leads.some((lead) => lead.status === 'skipped' || lead.status === 'stale')).toBe(false);
    const times = leads.map((lead) => Date.parse(lead.detectedAt));
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });
});

describe('activityHours', () => {
  const since = new Date(FIXTURE_NOW - 24 * 60 * MINUTE).toISOString();
  const activity = {
    since,
    buckets: [
      { hour: 0, channel: 'facebook' as const, items: 4, matches: 1 },
      { hour: 0, channel: 'x' as const, items: 2, matches: 0 },
      { hour: 23, channel: 'facebook' as const, items: 3, matches: 2 },
    ],
  };

  it('sums the channels of an hour and puts each lead in the hour it was detected', () => {
    const [newest, older] = [RADAR.leads[0]!, RADAR.leads.at(-1)!];
    const hours = activityHours(activity, [newest, older]);
    expect(hours).toHaveLength(24);
    expect(hours[0]).toMatchObject({ from: Date.parse(since), items: 6, matches: 1 });
    expect(hours[23]).toMatchObject({ items: 3, matches: 2 });
    expect(activityTotals(hours)).toEqual({ items: 9, matches: 3 });
    expect(hours.reduce((sum, hour) => sum + hour.leads, 0)).toBe(2);
    const hourOf = (lead: RadarLead) => hours[Math.floor((Date.parse(lead.detectedAt) - Date.parse(since)) / (60 * MINUTE))]!;
    expect(hourOf(newest).leads).toBeGreaterThan(0);
    expect(hourOf(newest).hot).toBe(RADAR.leads.some((lead) => hourOf(lead) === hourOf(newest) && [newest, older].includes(lead) && lead.score >= HOT_SCORE));
  });

  it('counts a lead caught after the counts were read in the last hour', () => {
    const late = { ...RADAR.leads[0]!, detectedAt: new Date(FIXTURE_NOW + 5 * MINUTE).toISOString() };
    expect(activityHours(activity, [late])[23]!.leads).toBe(1);
  });
});

describe('dustSpecks', () => {
  const sectors = radarSectors([{ channel: 'facebook', enabled: true }, { channel: 'x', enabled: true }], []);
  const since = new Date(FIXTURE_NOW - 24 * 60 * MINUTE).toISOString();

  it('draws a speck per read post inside its channel slice, the same place every time', () => {
    const activity = { since, buckets: [{ hour: 3, channel: 'facebook' as const, items: 5, matches: 0 }, { hour: 20, channel: 'x' as const, items: 2, matches: 0 }, { hour: 1, channel: 'reddit' as const, items: 9, matches: 0 }] };
    const specks = dustSpecks(activity, sectors);
    expect(specks).toHaveLength(7);
    expect(dustSpecks(activity, sectors)).toEqual(specks);
    for (const speck of specks) {
      const sector = sectors.find((s) => s.channel === speck.channel)!;
      const angle = ((Math.atan2(speck.x - 50, 50 - speck.y) * 180) / Math.PI + 360) % 360;
      expect(angle).toBeGreaterThanOrEqual(sector.from - 1e-6);
      expect(angle).toBeLessThanOrEqual(sector.to + 1e-6);
      expect(Math.hypot(speck.x - 50, speck.y - 50)).toBeLessThanOrEqual(RIM_PERCENT + 1e-6);
    }
    // An older hour sits further out than a newer one.
    const far = (channel: string) => Math.max(...specks.filter((s) => s.channel === channel).map((s) => Math.hypot(s.x - 50, s.y - 50)));
    expect(far('facebook')).toBeGreaterThan(far('x'));
  });

  it('thins a busy day to about the cap, keeping a speck for every bucket', () => {
    const activity = { since, buckets: [{ hour: 2, channel: 'facebook' as const, items: 5000, matches: 0 }, { hour: 9, channel: 'x' as const, items: 1, matches: 0 }] };
    const specks = dustSpecks(activity, sectors);
    expect(specks.length).toBeLessThanOrEqual(MAX_DUST + 1);
    expect(specks.filter((s) => s.channel === 'x')).toHaveLength(1);
  });
});

describe('listeningSources', () => {
  it('lists the sources that are on, those with leads of the day first, and counts the rest', () => {
    const enabled = SOURCES.filter((source) => source.enabled);
    const { rows, rest } = listeningSources(SOURCES, RADAR.leads, 2);
    expect(rows).toHaveLength(Math.min(2, enabled.length));
    expect(rest).toBe(Math.max(0, enabled.length - 2));
    for (const row of rows) {
      expect(row.source.enabled).toBe(true);
      expect(row.leads).toBe(RADAR.leads.filter((lead) => lead.sourceIds.includes(row.source.id)).length);
    }
    expect(rows[0]!.leads).toBeGreaterThanOrEqual(rows.at(-1)!.leads);
  });
});
