// gomfeed.com serves the agent's install scripts. Its build alone puts the PostHog project key in them,
// so the copies in the repo, on a self-hosted web and in the desktop app never send an install count.
// The same key, checked the same way, turns on the pages' visit counts (src/features/stats).

/** What packaging/install/install.sh and install.ps1 carry, quoted, where the key goes. */
export const STATS_KEY_PLACEHOLDER = '__GOMFEED_POSTHOG_KEY__';

/**
 * The build's PostHog project key (GOMFEED_POSTHOG_KEY), trimmed, or '' when there is none. A key
 * with anything but letters, digits, `_` and `-` is refused, since it lands inside a quoted shell
 * and PowerShell string and in the pages' script; the error never repeats it.
 */
export function statsKey(raw: string | undefined): string {
  const key = raw?.trim() ?? '';
  if (key && !/^[A-Za-z0-9_-]{8,128}$/.test(key)) throw new Error('GOMFEED_POSTHOG_KEY is not a PostHog project key');
  return key;
}

/** An install script as gomfeed.com serves it: with the key when the build has one, else as it is. */
export function withStatsKey(script: string, raw: string | undefined): string {
  const key = statsKey(raw);
  if (!key) return script;
  const quoted = `'${STATS_KEY_PLACEHOLDER}'`;
  if (script.split(quoted).length !== 2) throw new Error(`the install script must carry ${quoted} exactly once`);
  return script.replace(quoted, `'${key}'`);
}
