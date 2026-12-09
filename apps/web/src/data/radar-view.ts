import { type AgentSummary, type Channel, CHANNELS, HOT_SCORE, ITEM_ACTIVITY_HOURS, type ItemActivity, type Lead, type LeadPage, type LeadStatus, type Source, type SystemSourceSummary } from '@gomfeed/contracts';

import { holderOf, OPEN_STATUSES } from '@/features/leads/lead-holder';
import type { StreamStatus } from '@/lib/use-hub-events';

import { type PageCount, recentRuns, type RunOutcome } from './dashboard-view';

/** A kind of source the system reads for the workspace, with how many: the summary names none. */
export type SystemKind = Pick<SystemSourceSummary['kinds'][number], 'channel' | 'count'>;

// The dashboard's radar, derived from one page of the workspace's leads detected in the last 24
// hours (newest first) and its sources. Every function takes `now`, so a render is repeatable.

const MINUTE = 60_000;
/** How far back the radar looks, by detection time. */
export const RADAR_WINDOW_MS = 24 * 60 * MINUTE;
/**
 * Blips of a channel closer than this, in percent of the radar's box, are drawn as one with a
 * count: 24px between centres on the narrowest radar a phone draws.
 */
export const BLIP_GAP = 7.5;
/** Leads in the dock under the radar. */
export const DOCK_SIZE = 10;
/** Older leads the dock shows on a day without any: one fewer, as the help card sits above them. */
export const OLDER_DOCK_SIZE = 3;
/** Rows of the live feed beside the radar. */
export const FEED_SIZE = 9;
/** From this score up, a lead that is not hot still reads as a good match. */
export const GOOD_SCORE = 0.6;
/**
 * The narrowest sector a channel gets, in degrees, so a channel with one source stays readable;
 * with more listening channels than 360° holds at this width, they share the circle evenly.
 */
export const MIN_SECTOR_DEG = 45;
/** The slice of a channel nothing listens on: wide enough to name it, narrow enough to leave the face to the others. */
export const QUIET_SECTOR_DEG = 18;
/** The most specks of read posts the face draws; past it each speck stands for several posts. */
export const MAX_DUST = 140;
/** Sources listed in the rail's card. */
export const SOURCE_ROWS = 5;
/** Age rings drawn on the face, in minutes. */
export const RADAR_RINGS = [60, 360, 1440] as const;

/** Statuses the radar leaves out: nobody will work these. */
const HIDDEN: ReadonlySet<LeadStatus> = new Set(['skipped', 'stale']);

/** A scored lead on the radar: `score` is known. */
export type RadarLead = Lead & { score: number };

export interface RadarLeads {
  leads: RadarLead[];
  /** The page had more leads than it carried, so the count is a floor. */
  more: boolean;
}

/** Scored leads detected in the last 24 hours that someone may still work, newest first. */
export function radarLeads(page: { items: readonly Lead[]; nextCursor: LeadPage['nextCursor'] }, now: number): RadarLeads {
  const leads = page.items
    .filter((lead): lead is RadarLead => lead.score !== null && !HIDDEN.has(lead.status) && now - Date.parse(lead.detectedAt) <= RADAR_WINDOW_MS)
    .sort((a, b) => Date.parse(b.detectedAt) - Date.parse(a.detectedAt) || b.id.localeCompare(a.id));
  return { leads, more: page.nextCursor !== null };
}

/** What a seller reads instead of a score: hot, a good match, or worth a look. */
export type RadarTag = 'hot' | 'good' | 'watch';

export function radarTag(score: number): RadarTag {
  if (score >= HOT_SCORE) return 'hot';
  return score >= GOOD_SCORE ? 'good' : 'watch';
}

/** `open`: anyone may take it; `mine`: the signed-in member holds it; `taken`: someone else holds it or it was answered. */
export type HolderState = 'open' | 'mine' | 'taken';

export function holderState(lead: Pick<Lead, 'assignee' | 'status'>, me: string | null): HolderState {
  const holder = holderOf(lead, me);
  if (holder === 'me') return 'mine';
  if (holder === 'other' || !OPEN_STATUSES.has(lead.status)) return 'taken';
  return 'open';
}

/** What the filter row keeps: one channel or all, and all leads or only hot ones. */
export interface RadarFilter {
  channel: Channel | null;
  hotOnly: boolean;
}

export const NO_FILTER: RadarFilter = { channel: null, hotOnly: false };

export function passesFilter(lead: RadarLead, filter: RadarFilter): boolean {
  return (filter.channel === null || lead.item.channel === filter.channel) && (!filter.hotOnly || lead.score >= HOT_SCORE);
}

/** Scored leads someone may still work, newest first, whatever their age: what the dock shows when the day caught none. */
export function latestLeads(page: { items: readonly Lead[] }): RadarLead[] {
  return page.items
    .filter((lead): lead is RadarLead => lead.score !== null && !HIDDEN.has(lead.status))
    .sort((a, b) => Date.parse(b.detectedAt) - Date.parse(a.detectedAt) || b.id.localeCompare(a.id));
}

/** One channel's slice of the face, clockwise from the top, in degrees. */
export interface RadarSector {
  channel: Channel;
  from: number;
  to: number;
  /** No source of the channel is on and the day caught no lead there: nothing can show up in the slice. */
  quiet: boolean;
}

/**
 * The channels the workspace has sources or leads on: those that listen (a source switched on, or
 * a lead of the day) in `CHANNELS` order, then the quiet ones, so the quiet slices sit together at
 * the end of the circle. A listening channel gets a slice as wide as its share of the sources that
 * are on plus the leads of the day, so a channel that catches most leads has the room to show them,
 * and at least `MIN_SECTOR_DEG`; a quiet one gets `QUIET_SECTOR_DEG`. One channel takes the whole circle, and so do equal slices when none listens.
 */
export function radarSectors(
  sources: readonly Pick<Source, 'channel' | 'enabled'>[],
  leads: readonly Pick<Lead, 'item'>[],
  system: readonly SystemKind[] = [],
): RadarSector[] {
  const weight = new Map<Channel, number>();
  for (const source of sources) weight.set(source.channel, (weight.get(source.channel) ?? 0) + (source.enabled ? 1 : 0));
  for (const kind of system) weight.set(kind.channel, (weight.get(kind.channel) ?? 0) + kind.count);
  for (const lead of leads) weight.set(lead.item.channel, (weight.get(lead.item.channel) ?? 0) + 1);
  const known = CHANNELS.filter((channel) => weight.has(channel));
  if (!known.length) return [];
  const loud = known.filter((channel) => weight.get(channel)! > 0);
  const channels = [...loud, ...known.filter((channel) => !weight.get(channel))];

  let width = new Map<Channel, number>(channels.map((c) => [c, 360 / channels.length]));
  if (loud.length) {
    const room = 360 - (channels.length - loud.length) * QUIET_SECTOR_DEG;
    // The floor shrinks when the listening channels cannot all have it, so the circle still closes.
    const floor = Math.min(MIN_SECTOR_DEG, room / loud.length);
    // Water-filling: channels whose share falls below the floor get the floor, the rest share what is left.
    const floored = new Set<Channel>();
    for (;;) {
      const free = loud.filter((c) => !floored.has(c));
      const left = room - floored.size * floor;
      const total = free.reduce((sum, c) => sum + weight.get(c)!, 0);
      width = new Map(channels.map((c) => [c, !weight.get(c) ? QUIET_SECTOR_DEG : floored.has(c) ? floor : (left * weight.get(c)!) / total]));
      const below = free.filter((c) => width.get(c)! < floor);
      if (!below.length || below.length === free.length) break;
      for (const c of below) floored.add(c);
    }
  }
  let from = 0;
  return channels.map((channel) => {
    const sector = { channel, from, to: from + width.get(channel)!, quiet: !weight.get(channel) };
    from = sector.to;
    return sector;
  });
}

/** Distance from the centre for a lead this old, 0–1 of the face: 0.2 just now, 1 at 24 hours. */
export function radiusOf(ageMs: number): number {
  const age = Math.min(1, Math.max(0, ageMs / RADAR_WINDOW_MS));
  return 0.2 + 0.8 * Math.sqrt(age);
}

/** The outer rim's radius, in percent of the radar's box. */
export const RIM_PERCENT = 46.8;

/** A stable number in [0, 1) from a lead id, so a blip keeps its angle across renders. */
function unitHash(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

export interface BlipPosition {
  /** Percent of the radar's box from its left and top edges. */
  x: number;
  y: number;
  /** Degrees clockwise from the top. */
  angle: number;
}

/** Where a lead's blip sits: its channel's slice (inside 12%–88% of it) and its age as the distance. */
export function blipPosition(lead: Pick<Lead, 'id' | 'item' | 'detectedAt'>, sectors: readonly RadarSector[], now: number): BlipPosition {
  const sector = sectors.find((s) => s.channel === lead.item.channel) ?? { from: 0, to: 360 };
  const angle = sector.from + (sector.to - sector.from) * (0.12 + 0.76 * unitHash(lead.id));
  const r = radiusOf(now - Date.parse(lead.detectedAt)) * RIM_PERCENT;
  const rad = (angle * Math.PI) / 180;
  return { x: 50 + r * Math.sin(rad), y: 50 - r * Math.cos(rad), angle };
}

/** A mark on the face: one lead, or the leads of a channel that fall within `BLIP_GAP` of each other. */
export interface RadarBlip extends BlipPosition {
  /** The oldest lead's id, which stays while newer leads join. */
  id: string;
  channel: Channel;
  /** Newest first. */
  leads: RadarLead[];
}

/**
 * Every lead of the day as a blip, newest first. A lead within `BLIP_GAP` of an older blip of its
 * channel joins it instead of covering it, so a run that catches many leads at once reads as a few
 * counted blips, each far enough from the next to point at. A blip sits where its oldest lead does.
 */
export function radarBlips(leads: readonly RadarLead[], sectors: readonly RadarSector[], now: number): RadarBlip[] {
  const drawn: RadarBlip[] = [];
  for (const lead of leads.toReversed()) {
    const at = blipPosition(lead, sectors, now);
    const near = drawn.find((blip) => blip.channel === lead.item.channel && Math.hypot(blip.x - at.x, blip.y - at.y) < BLIP_GAP);
    if (near) near.leads.unshift(lead);
    else drawn.push({ id: lead.id, channel: lead.item.channel, leads: [lead], ...at });
  }
  return drawn.reverse();
}

/** The first leads of the dock under the current filter, newest first. */
export function dockLeads(leads: readonly RadarLead[], filter: RadarFilter, size = DOCK_SIZE): RadarLead[] {
  return leads.filter((lead) => passesFilter(lead, filter)).slice(0, size);
}

export interface RadarSummary {
  /** Leads in the last 24 hours. */
  day: PageCount;
  /** Hot leads nobody took yet. */
  hotOpen: number;
  /** Leads per channel, for the filter pills. */
  byChannel: Partial<Record<Channel, number>>;
}

export function radarSummary({ leads, more }: RadarLeads, me: string | null): RadarSummary {
  const byChannel: Partial<Record<Channel, number>> = {};
  for (const lead of leads) byChannel[lead.item.channel] = (byChannel[lead.item.channel] ?? 0) + 1;
  return {
    day: { count: leads.length, more },
    hotOpen: leads.filter((lead) => lead.score >= HOT_SCORE && holderState(lead, me) === 'open').length,
    byChannel,
  };
}

/**
 * Whether the radar hears anything. `offline`: the event stream dropped and is reconnecting.
 * `idle`: the stream is up but nothing can collect: no source is on, or every enabled source
 * reads through an account and no agent is online. Otherwise `live`, as it always is while the
 * system reads sources of the workspace's industry: the hub reads those itself.
 */
export type ListeningState = 'live' | 'idle' | 'offline';

export interface Listening {
  state: ListeningState;
  /** Why the radar is idle. */
  reason: 'noSource' | 'noAgent' | null;
  /** Enabled sources, the system's included, and the channels they cover, for "listening to N sources on M channels". */
  sources: number;
  channels: number;
}

export function listening(
  stream: StreamStatus,
  agents: readonly Pick<AgentSummary, 'status'>[],
  sources: readonly Source[],
  system: readonly SystemKind[] = [],
): Listening {
  const enabled = sources.filter((source) => source.enabled);
  const systemCount = system.reduce((sum, kind) => sum + kind.count, 0);
  const channels = new Set([...enabled.map((source) => source.channel), ...system.map((kind) => kind.channel)]);
  const counts = { sources: enabled.length + systemCount, channels: channels.size };
  if (stream === 'reconnecting') return { state: 'offline', reason: null, ...counts };
  if (systemCount > 0) return { state: 'live', reason: null, ...counts };
  if (!enabled.length) return { state: 'idle', reason: 'noSource', ...counts };
  const agentOnline = agents.some((agent) => agent.status === 'online');
  const canRun = enabled.some((source) => source.backend === 'public' || agentOnline);
  return canRun ? { state: 'live', reason: null, ...counts } : { state: 'idle', reason: 'noAgent', ...counts };
}

/** One row of the live feed: a lead the radar caught, the leads it caught in one minute, or the latest run of a source. */
export type FeedEvent =
  | { kind: 'lead'; at: string; lead: RadarLead }
  | { kind: 'leads'; at: string; leads: RadarLead[] }
  | { kind: 'run'; at: string; source: Source; outcome: RunOutcome };

/**
 * Caught leads and each source's latest run within the radar's 24 hours, newest first. Leads caught
 * in the same minute share one row, as the dock already lists them one by one. A run counts from
 * its end, or its start while running; an older run stays out, as its row shows only the time.
 */
export function feedEvents(leads: readonly RadarLead[], sources: readonly Source[], now: number, limit = FEED_SIZE): FeedEvent[] {
  const minutes = new Map<number, RadarLead[]>();
  for (const lead of leads) {
    const minute = Math.floor(Date.parse(lead.detectedAt) / MINUTE);
    minutes.set(minute, [...(minutes.get(minute) ?? []), lead]);
  }
  const events: FeedEvent[] = [...minutes.values()].map((caught) =>
    caught.length === 1 ? { kind: 'lead', at: caught[0]!.detectedAt, lead: caught[0]! } : { kind: 'leads', at: caught[0]!.detectedAt, leads: caught },
  );
  for (const { source, run, outcome } of recentRuns(sources, sources.length)) {
    const at = run.finishedAt ?? run.startedAt;
    if (now - Date.parse(at) <= RADAR_WINDOW_MS) events.push({ kind: 'run', at, source, outcome });
  }
  return events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, limit);
}

/**
 * A lead this screen has not shown yet counts as just arrived for this long after its detection.
 * Wide enough for a busy run, whose leads reach the radar only once scored; narrow enough that a
 * reconnect does not replay the morning.
 */
export const ARRIVAL_WINDOW_MS = 15 * MINUTE;
/** The most arrivals played at once; the rest take their place quietly. */
export const MAX_ARRIVALS = 3;

/**
 * The clock to tell a lead's age by: `now`, or the lead's detection when that is later. The screen's
 * clock ticks every 30 seconds, so a fresh lead would otherwise read as caught in the future.
 */
export function nowFor(lead: Pick<RadarLead, 'detectedAt'>, now: number): number {
  return Math.max(now, Date.parse(lead.detectedAt));
}

/**
 * Leads new since the last read (`seen` holds its ids) and detected within `ARRIVAL_WINDOW_MS`,
 * newest first and at most `MAX_ARRIVALS`. An old lead that shows up again after a reconnect is
 * not an arrival.
 */
export function newArrivals(seen: ReadonlySet<string>, leads: readonly RadarLead[], now: number): RadarLead[] {
  return leads
    .filter((lead) => !seen.has(lead.id) && now - Date.parse(lead.detectedAt) < ARRIVAL_WINDOW_MS)
    .sort((a, b) => Date.parse(b.detectedAt) - Date.parse(a.detectedAt))
    .slice(0, MAX_ARRIVALS);
}

const HOUR = 60 * MINUTE;

/** One hour of the day's strip: posts first read in it and the leads caught in it. */
export interface ActivityHour {
  /** When the hour starts. */
  from: number;
  items: number;
  matches: number;
  leads: number;
  /** Some lead of the hour is hot. */
  hot: boolean;
}

/**
 * The hub's hourly counts of read posts, oldest hour first, each with the day's leads detected in
 * it. A lead later than the last hour (the counts were read a moment before it) joins the last.
 */
export function activityHours(activity: ItemActivity, leads: readonly RadarLead[]): ActivityHour[] {
  const since = Date.parse(activity.since);
  const hours: ActivityHour[] = Array.from({ length: ITEM_ACTIVITY_HOURS }, (_, i) => ({ from: since + i * HOUR, items: 0, matches: 0, leads: 0, hot: false }));
  for (const bucket of activity.buckets) {
    const hour = hours[bucket.hour]!;
    hour.items += bucket.items;
    hour.matches += bucket.matches;
  }
  for (const lead of leads) {
    const index = Math.floor((Date.parse(lead.detectedAt) - since) / HOUR);
    if (index < 0) continue;
    const hour = hours[Math.min(index, ITEM_ACTIVITY_HOURS - 1)]!;
    hour.leads += 1;
    hour.hot ||= lead.score >= HOT_SCORE;
  }
  return hours;
}

/** Posts read and posts matching the industry over the whole strip. */
export function activityTotals(hours: readonly ActivityHour[]): { items: number; matches: number } {
  return hours.reduce((sum, hour) => ({ items: sum.items + hour.items, matches: sum.matches + hour.matches }), { items: 0, matches: 0 });
}

export interface DustSpeck {
  key: string;
  channel: Channel;
  /** Percent of the radar's box from its left and top edges. */
  x: number;
  y: number;
}

/**
 * Read posts as specks on the face: each in its channel's slice, as far out as its hour is old.
 * One speck per post up to `MAX_DUST`; past that every bucket is thinned by the same share, and
 * keeps at least one. A speck's place comes from its bucket and index, so it does not jump between renders.
 */
export function dustSpecks(activity: ItemActivity, sectors: readonly RadarSector[]): DustSpeck[] {
  const total = activity.buckets.reduce((sum, bucket) => sum + bucket.items, 0);
  const share = Math.min(1, MAX_DUST / Math.max(1, total));
  const specks: DustSpeck[] = [];
  for (const bucket of activity.buckets) {
    const sector = sectors.find((s) => s.channel === bucket.channel);
    if (!sector) continue;
    const count = Math.max(1, Math.round(bucket.items * share));
    for (let i = 0; i < count; i += 1) {
      const key = `${bucket.channel}-${bucket.hour}-${i}`;
      const angle = sector.from + (sector.to - sector.from) * (0.04 + 0.92 * unitHash(key));
      // Hour 0 is the oldest; the speck sits somewhere inside its hour.
      const age = (ITEM_ACTIVITY_HOURS - bucket.hour - unitHash(`${key}-age`)) * HOUR;
      const r = radiusOf(age) * RIM_PERCENT;
      const rad = (angle * Math.PI) / 180;
      specks.push({ key, channel: bucket.channel, x: 50 + r * Math.sin(rad), y: 50 - r * Math.cos(rad) });
    }
  }
  return specks;
}

/** A source the radar listens to, with what it brought. */
export interface SourceRow {
  source: Source;
  /** Leads of the day read from it. */
  leads: number;
}

/**
 * The sources switched on, those with leads of the day first, then by their latest run. `rest`
 * counts the ones past `limit`.
 */
export function listeningSources(sources: readonly Source[], leads: readonly RadarLead[], limit = SOURCE_ROWS): { rows: SourceRow[]; rest: number } {
  const caught = new Map<string, number>();
  for (const lead of leads) for (const id of lead.sourceIds) caught.set(id, (caught.get(id) ?? 0) + 1);
  const ranAt = (source: Source) => (source.lastRun ? Date.parse(source.lastRun.finishedAt ?? source.lastRun.startedAt) : 0);
  const rows = sources
    .filter((source) => source.enabled)
    .map((source) => ({ source, leads: caught.get(source.id) ?? 0 }))
    .sort((a, b) => b.leads - a.leads || ranAt(b.source) - ranAt(a.source));
  return { rows: rows.slice(0, limit), rest: Math.max(0, rows.length - limit) };
}

/** The lead list showing what the radar shows: the last 24 hours, of one channel when given. */
export const dayLeadsHref =
  (ws: string) =>
  (channel?: Channel): string =>
    `/w/${ws}/leads?${channel ? `channel=${channel}&` : ''}since=24h`;
