import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STATS_KEY_PLACEHOLDER, statsKey, withStatsKey } from './install-scripts';

const INSTALL_DIR = join(import.meta.dirname, '..', '..', '..', 'packaging', 'install');
const scripts = ['install.sh', 'install.ps1'].map((name) => [name, readFileSync(join(INSTALL_DIR, name), 'utf8')] as const);

describe('the install scripts gomfeed.com serves', () => {
  it.each(scripts)('%s gets the key in place of its one placeholder', (_name, script) => {
    const served = withStatsKey(script, 'phc_TestKey_0123456789');
    expect(served).toContain("'phc_TestKey_0123456789'");
    expect(served).not.toContain(STATS_KEY_PLACEHOLDER);
    expect(served.length).toBe(script.length - STATS_KEY_PLACEHOLDER.length + 'phc_TestKey_0123456789'.length);
  });

  it.each(scripts)('%s stays as in the repo, sending nothing, when the build has no key', (_name, script) => {
    expect(withStatsKey(script, undefined)).toBe(script);
    expect(withStatsKey(script, '')).toBe(script);
  });

  it('refuses a key that could break out of the quoted string, without repeating it', () => {
    const [, script] = scripts[0]!;
    for (const key of ["phc_x'; rm -rf ~; '", 'phc_$(id)xxxx', 'short']) {
      expect(() => withStatsKey(script, key)).toThrow('GOMFEED_POSTHOG_KEY is not a PostHog project key');
    }
    expect(() => withStatsKey('no placeholder here', 'phc_TestKey_0123456789')).toThrow('exactly once');
  });
});

describe('statsKey', () => {
  it('is the trimmed key, or empty when the build has none', () => {
    expect(statsKey(' phc_TestKey_0123456789\n')).toBe('phc_TestKey_0123456789');
    expect(statsKey(undefined)).toBe('');
    expect(statsKey('  ')).toBe('');
  });

  it('refuses a key that is not a PostHog project key, without repeating it', () => {
    expect(() => statsKey('phc_</script>xx')).toThrow('GOMFEED_POSTHOG_KEY is not a PostHog project key');
  });
});
