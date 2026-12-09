import { describe, expect, it } from 'vitest';
import { OperatorError, parseAccountFlags, readLimitsFromLegacy } from '../../src/cli/import-sqlite.ts';

const FB = '0193a000-0000-7000-8000-0000000000a1';
const RD = '0193a000-0000-7000-8000-0000000000a2';

describe('legacy read limits', () => {
  it('keeps a legacy window, writing an end of 24 as 0', () => {
    expect(readLimitsFromLegacy({ dailyRuns: 30, hours: [22, 6] })).toEqual({ limits: { dailyRunCap: 30, activeHours: [22, 6] }, warnings: [] });
    expect(readLimitsFromLegacy({ dailyRuns: 30, hours: [8, 24] }).limits).toEqual({ dailyRunCap: 30, activeHours: [8, 0] });
    expect(readLimitsFromLegacy({ dailyRuns: 30, hours: [0, 24] }).limits).toEqual({ dailyRunCap: 30, activeHours: null });
    expect(readLimitsFromLegacy({ dailyRuns: 30 }).limits).toEqual({ dailyRunCap: 30, activeHours: null });
  });

  it('bounds the cap to the hub range and refuses an empty window', () => {
    // Legacy 0 is "never read": the cap cannot say that, so the import turns the sources off.
    expect(readLimitsFromLegacy({ dailyRuns: 0 })).toEqual({
      limits: { dailyRunCap: 1, activeHours: null },
      warnings: [expect.stringContaining('imported disabled')],
    });
    expect(readLimitsFromLegacy({ dailyRuns: 900 }).limits?.dailyRunCap).toBe(500);
    expect(readLimitsFromLegacy({ dailyRuns: 30, hours: [9, 9] })).toEqual({ limits: null, warnings: [expect.stringContaining('empty window')] });
  });
});

describe('--account flags', () => {
  it('groups the ids of one legacy name', () => {
    expect(parseAccountFlags([`Agent=${FB}`, `Agent=${RD}`, `my=profile=${FB}`])).toEqual(
      new Map([
        ['Agent', [FB, RD]],
        ['my=profile', [FB]],
      ]),
    );
  });

  it('rejects a missing name or an id that is not a uuid', () => {
    for (const bad of ['Agent', `=${FB}`, 'Agent=abc', 'Agent=']) expect(() => parseAccountFlags([bad])).toThrow(OperatorError);
  });
});
