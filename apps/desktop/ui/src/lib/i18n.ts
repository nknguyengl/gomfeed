import { createContext, useContext } from 'react';
import en from '../../i18n/en.json';
import vi from '../../i18n/vi.json';
import type { Lang } from './bridge';

export type Strings = typeof vi;
export const STRINGS: Record<Lang, Strings> = { vi, en };

/** Before the app answers, the window guesses from the system language, as the app itself does. */
export function guessLang(locale: string | undefined): Lang {
  return locale?.toLowerCase().startsWith('vi') ? 'vi' : 'en';
}

export const StringsContext = createContext<Strings>(vi);
export const useStrings = () => useContext(StringsContext);

/** An error key from the app, shown in the member's language; unknown keys fall back to `internal`. */
export function errorText(s: Strings, key: string): string {
  return (s.errors as Record<string, string>)[key] ?? s.errors.internal;
}

/** A string with `{name}` holes, filled from `vars`. */
export function fill(text: string, vars: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (hole, name: string) => (name in vars ? String(vars[name]) : hole));
}
