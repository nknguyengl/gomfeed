// gomfeed.com serves the agent's install scripts. Its build alone puts the PostHog project key in them,
// so the copies in the repo, on a self-hosted web and in the desktop app never send an install count.

/** What packaging/install/install.sh and install.ps1 carry, quoted, where the key goes. */
export const STATS_KEY_PLACEHOLDER = '__GOMFEED_POSTHOG_KEY__';

/**
 * An install script as gomfeed.com serves it: with the key when the build has one, else as it is.
 * A key with anything but letters, digits, `_` and `-` is refused, since it lands inside a quoted
 * shell and PowerShell string; the error never repeats it.
 */
export function withStatsKey(script: string, key: string | undefined): string {
  if (!key) return script;
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(key)) throw new Error('GOMFEED_POSTHOG_KEY is not a PostHog project key');
  const quoted = `'${STATS_KEY_PLACEHOLDER}'`;
  if (script.split(quoted).length !== 2) throw new Error(`the install script must carry ${quoted} exactly once`);
  return script.replace(quoted, `'${key}'`);
}
