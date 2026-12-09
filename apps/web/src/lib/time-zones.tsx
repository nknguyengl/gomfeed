'use client';

import { DEFAULT_TIMEZONE, Timezone } from '@gomfeed/contracts';
import { useEffect, useState } from 'react';

export const TIME_ZONE_LIST_ID = 'time-zone-names';

/** The browser's own zone when the hub would accept it, else the hub default. Browser only. */
export function browserTimeZone(): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return Timezone.safeParse(tz).success ? tz : DEFAULT_TIMEZONE;
}

/**
 * Suggestions for a time zone `<input list>`; free text stays allowed and is validated by the schema.
 * The list is the browser's: Node and each browser name zones differently, so the server renders
 * none and the browser fills them in once hydrated.
 */
export function TimeZoneOptions() {
  const [names, setNames] = useState<readonly string[]>([]);
  useEffect(() => {
    if (typeof Intl.supportedValuesOf === 'function') setNames(Intl.supportedValuesOf('timeZone'));
  }, []);
  return (
    <datalist id={TIME_ZONE_LIST_ID}>
      {names.map((n) => (
        <option key={n} value={n} />
      ))}
    </datalist>
  );
}

/** A zone as a person reads it: "(GMT+7) Asia/Saigon". The offset is the one in force at `at`. */
export function timeZoneLabel(zone: string, at: Date = new Date()): string {
  try {
    const offset = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(at).find((part) => part.type === 'timeZoneName')?.value;
    return offset ? `(${offset}) ${zone}` : zone;
  } catch {
    return zone;
  }
}
