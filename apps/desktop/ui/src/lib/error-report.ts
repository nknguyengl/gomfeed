import { createContext, useContext } from 'react';
import { toast } from 'sonner';
import { asUiError } from './bridge';
import { errorText, type Strings } from './i18n';
import { isMac, isWindows } from './platform';

/** The app's version, for the error details a member copies; each screen provides the one it knows. */
export const AppVersionContext = createContext<string>('');
export const useAppVersion = () => useContext(AppVersionContext);

function osName(): string {
  if (isMac()) return 'macOS';
  if (isWindows()) return 'Windows';
  return navigator.platform || 'unknown';
}

/**
 * What a member pastes to whoever helps them: the app's version, the computer, the time, the error's
 * code and its own words. Plain text in English, the same whatever language the window shows.
 */
export function errorReport(what: { code?: string; detail: string }, version: string, now: Date = new Date()): string {
  const lines = [`Gomfeed ${version || 'unknown'}`, `OS: ${osName()}`, `Time: ${now.toISOString()}`];
  if (what.code) lines.push(`Code: ${what.code}`);
  if (what.detail) lines.push('', what.detail);
  return lines.join('\n');
}

/** Puts the report on the clipboard; false when the webview refuses it. */
export async function copyReport(what: { code?: string; detail: string }, version: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(errorReport(what, version));
    return true;
  } catch {
    return false;
  }
}

/** A failed command as a toast: the plain sentence only, with a button that copies the details. */
export function toastError(s: Strings, err: unknown, version: string): void {
  const error = asUiError(err);
  toast.error(errorText(s, error.key), {
    action: {
      label: s.app.copy,
      onClick: () =>
        void copyReport(error, version).then((ok) => (ok ? toast.success(s.app.copied) : toast.error(s.app.copyFailed))),
    },
  });
}
