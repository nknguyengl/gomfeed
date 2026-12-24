// gomfeed.com serves the agent's install scripts. Its build alone puts the PostHog project key in them,
// so the copies in the repo, on a self-hosted web and in the desktop app never send an install count.
// The same key, checked the same way, turns on the pages' visit counts (src/features/stats).
import { statsKey } from '@gomfeed/web-kit/stats/key';

export { statsKey };

/** What packaging/install/install.sh and install.ps1 carry, quoted, where the key goes. */
export const STATS_KEY_PLACEHOLDER = '__GOMFEED_POSTHOG_KEY__';

/** An install script as gomfeed.com serves it: with the key when the build has one, else as it is. */
export function withStatsKey(script: string, raw: string | undefined): string {
  const key = statsKey(raw);
  if (!key) return script;
  const quoted = `'${STATS_KEY_PLACEHOLDER}'`;
  if (script.split(quoted).length !== 2) throw new Error(`the install script must carry ${quoted} exactly once`);
  return script.replace(quoted, `'${key}'`);
}
