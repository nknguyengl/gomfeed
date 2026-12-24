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
