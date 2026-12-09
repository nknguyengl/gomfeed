import type messages from '../../messages/vi.json';
import type { AppLocale, FORMATS } from './config';

// Vietnamese is the source catalog: a key that is not in vi.json fails the typecheck.
declare module 'next-intl' {
  interface AppConfig {
    Locale: AppLocale;
    Messages: typeof messages;
    Formats: typeof FORMATS;
  }
}
