/**
 * Calendar arithmetic in a workspace's time zone, through Intl. Postgres is not asked: its tz
 * database may lack names Intl and the browsers accept (`Asia/Saigon` on a Debian image).
 */

const HOUR_MS = 3_600_000;

const zoneFormats = new Map<string, Intl.DateTimeFormat | null>();

/** Whether Intl knows the zone; these helpers read an unknown one as UTC. */
export const isKnownTimeZone = (timeZone: string): boolean => zoneFormat(timeZone) !== null;

/** One formatter per zone, built once (a slot search reads many instants); null for a zone Intl does not know. */
function zoneFormat(timeZone: string): Intl.DateTimeFormat | null {
  if (!zoneFormats.has(timeZone)) {
    let format: Intl.DateTimeFormat | null;
    try {
      format = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    } catch {
      format = null;
    }
    zoneFormats.set(timeZone, format);
  }
  return zoneFormats.get(timeZone) ?? null;
}

/** Offset of `timeZone` from UTC at `at`, in ms (positive east of Greenwich); UTC for an unknown zone. */
function offsetMs(timeZone: string, at: number): number {
  const format = zoneFormat(timeZone);
  if (!format) return 0;
  const parts = Object.fromEntries(format.formatToParts(new Date(at)).map((p) => [p.type, p.value]));
  const local = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second));
  return local - Math.floor(at / 1000) * 1000;
}

/** The wall clock of `at` in `timeZone`, read through the UTC getters. */
export const wallClock = (timeZone: string, at: Date): Date => new Date(at.getTime() + offsetMs(timeZone, at.getTime()));
/** `YYYY-MM-DD` of `at` in `timeZone`. */
export const dayIn = (timeZone: string, at: Date): string => wallClock(timeZone, at).toISOString().slice(0, 10);
/** Hour of day (0–23) of `at` in `timeZone`. */
export const hourIn = (timeZone: string, at: Date): number => wallClock(timeZone, at).getUTCHours();

/** The UTC instant of local midnight starting `YYYY-MM-DD` in `timeZone`. */
export function localMidnight(timeZone: string, day: string): number {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const wall = Date.UTC(year, month - 1, date);
  // Two passes settle a midnight near a DST change.
  const first = wall - offsetMs(timeZone, wall);
  return wall - offsetMs(timeZone, first);
}

/** Start of the local day after the one `at` falls in. */
export function startOfNextLocalDay(timeZone: string, at: number): number {
  const today = localMidnight(timeZone, dayIn(timeZone, new Date(at)));
  // A local day lasts 23 to 25 hours, so today's midnight + 26 h lies in the next one.
  return localMidnight(timeZone, dayIn(timeZone, new Date(today + 26 * HOUR_MS)));
}

/** `[start, end)` of the local calendar month `at` falls in, as UTC instants. */
export function localMonth(timeZone: string, at: Date): { start: Date; end: Date } {
  const [year, month] = dayIn(timeZone, at).split('-').map(Number) as [number, number];
  const pad = (n: number) => String(n).padStart(2, '0');
  const next = month === 12 ? `${year + 1}-01-01` : `${year}-${pad(month + 1)}-01`;
  return { start: new Date(localMidnight(timeZone, `${year}-${pad(month)}-01`)), end: new Date(localMidnight(timeZone, next)) };
}

/** `[start, end)` of the local day `at` falls in. */
export function localDay(timeZone: string, at: Date): { start: Date; end: Date } {
  const start = localMidnight(timeZone, dayIn(timeZone, at));
  return { start: new Date(start), end: new Date(startOfNextLocalDay(timeZone, at.getTime())) };
}
