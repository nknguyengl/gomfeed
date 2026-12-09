import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useRadarArrivals } from './use-radar-arrivals';
import { type RadarLead, radarLeads } from '@/data/radar-view';
import { LEADS } from '@/test/fixtures/leads';
import { FIXTURE_NOW } from '@/test/fixtures/workspace';

const BASE = radarLeads({ items: LEADS, nextCursor: null }, FIXTURE_NOW).leads;
const lead = (id: string, minutesAgo: number): RadarLead => ({ ...BASE[0]!, id: id as RadarLead['id'], detectedAt: new Date(FIXTURE_NOW - minutesAgo * 60_000).toISOString() });

function setup(initial: readonly RadarLead[] | undefined) {
  return renderHook(({ leads }) => useRadarArrivals(leads, FIXTURE_NOW), { initialProps: { leads: initial } });
}

describe('useRadarArrivals', () => {
  it('takes the first read as the baseline, even with fresh leads in it', () => {
    const { result, rerender } = setup(undefined);
    expect(result.current).toEqual([]);
    rerender({ leads: [lead('a', 0.5), ...BASE] });
    expect(result.current).toEqual([]);
  });

  it('reports a lead that shows up between two reads and was detected in the last fifteen minutes', () => {
    const { result, rerender } = setup(BASE);
    rerender({ leads: [lead('new', 0.5), ...BASE] });
    expect(result.current.map((l) => l.id)).toEqual(['new']);
  });

  it('still reports a lead that a busy run scored minutes after catching it', () => {
    const { result, rerender } = setup(BASE);
    rerender({ leads: [lead('late', 6), ...BASE] });
    expect(result.current.map((l) => l.id)).toEqual(['late']);
  });

  it('lets an old lead read again after a reconnect land quietly', () => {
    const { result, rerender } = setup(BASE);
    rerender({ leads: [lead('resynced', 40), ...BASE] });
    expect(result.current).toEqual([]);
  });

  it('plays only the three newest of five that arrive at once', () => {
    const { result, rerender } = setup(BASE);
    const five = [lead('a', 0.1), lead('b', 0.3), lead('c', 0.5), lead('d', 0.7), lead('e', 0.9)];
    rerender({ leads: [...five, ...BASE] });
    expect(result.current.map((l) => l.id)).toEqual(['a', 'b', 'c']);
  });

  it('does not report a lead twice, even after it left the list and came back', () => {
    const { result, rerender } = setup(BASE);
    const fresh = lead('once', 0.2);
    rerender({ leads: [fresh, ...BASE] });
    rerender({ leads: BASE });
    rerender({ leads: [fresh, ...BASE] });
    expect(result.current).toEqual([]);
  });
});
