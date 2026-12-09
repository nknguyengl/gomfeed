import { describe, expect, it } from 'vitest';

import { TONE_CLASS } from '@/components/app/status-badge';

import * as maps from './status-tone';

const TONES = Object.keys(TONE_CLASS);
const entries = Object.entries(maps).flatMap(([map, values]) => Object.entries(values as Record<string, string>).map(([state, tone]) => ({ map, state, tone })));

describe('status tones', () => {
  it('uses only the five tones', () => {
    for (const { tone } of entries) expect(TONES).toContain(tone);
  });

  it.each([
    ['a failure', /fail|error|unauthorized/, 'err'],
    ['a running state', /running|posting|leased|started|dispatched/, 'info'],
    ['a paused, cancelled or not started state', /cancel|skipped|offline|revoked|never|queued|scheduled|^off$/, 'off'],
    ['a done or healthy state', /^(ok|posted|verified|succeeded|online|live|ready|on)$/, 'ok'],
    ['an unknown outcome', /^unknown$/, 'warn'],
  ])('gives %s one tone on every map', (_, pattern, tone) => {
    const matching = entries.filter((entry) => pattern.test(entry.state));
    expect(matching.length).toBeGreaterThan(0);
    for (const entry of matching) expect(entry, `${entry.map}.${entry.state}`).toMatchObject({ tone });
  });
});
