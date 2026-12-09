import { readFileSync } from 'node:fs';
import { SYSTEM_REASON_MAX } from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';

// `withSystem` takes a reason of at most 500 characters, and the system admin prefixes the
// operator's reason with what it does. The longest reason the back office accepts must still fit
// behind the longest of those prefixes.
const WITH_SYSTEM_MAX = 500;
const source = readFileSync(new URL('../../src/modules/identity/system-admin.ts', import.meta.url), 'utf8');

describe('reason length of a back-office write', () => {
  it('fits behind the longest purpose', () => {
    const prefixed = [...source.matchAll(/`([a-z ]+): \$\{(?:input\.)?reason\}`/g)].map((m) => m[1]!);
    expect(prefixed.length).toBeGreaterThan(5);
    const longest = Math.max(...prefixed.map((purpose) => `${purpose}: `.length));
    expect(longest + SYSTEM_REASON_MAX).toBeLessThanOrEqual(WITH_SYSTEM_MAX);
  });
});
