import type messages from '../../messages/vi.json';
import type { SiteLocale } from '../site-config';

// Vietnamese is the source catalog: a key that is not in vi.json fails the typecheck.
declare module 'next-intl' {
  interface AppConfig {
    Locale: SiteLocale;
    Messages: typeof messages;
  }
}
