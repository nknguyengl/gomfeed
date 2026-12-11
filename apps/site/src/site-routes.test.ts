import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEFAULT_LOCALE, LOCALES, localePath } from './site-config';

const APP = path.join(import.meta.dirname, 'app');

/** The folder holding a language's pages: Vietnamese in the `(vi)` group at the root, the others under their code. */
const localeDir = (locale: string) => path.join(APP, locale === DEFAULT_LOCALE ? `(${locale})` : locale);

describe('the pages of each language', () => {
  it.each(LOCALES)('%s has its own root layout and front page, rendered in that language', (locale) => {
    for (const file of ['layout.tsx', 'page.tsx']) {
      const source = path.join(localeDir(locale), file);
      expect(existsSync(source), source).toBe(true);
    }
    expect(readFileSync(path.join(localeDir(locale), 'layout.tsx'), 'utf8')).toContain(`<SiteRoot locale="${locale}">`);
    expect(readFileSync(path.join(localeDir(locale), 'page.tsx'), 'utf8')).toContain(`setRequestLocale('${locale}')`);
  });

  it('keeps every page inside a language folder, so none renders without a language', () => {
    const folders = readdirSync(APP, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    expect(folders.sort()).toEqual(LOCALES.map((l) => path.basename(localeDir(l))).sort());
  });

  it('serves Vietnamese at the root and the other languages under their code', () => {
    expect(localePath('vi', '/')).toBe('/');
    expect(localePath('vi', '/download/')).toBe('/download/');
    expect(localePath('en', '/')).toBe('/en/');
    expect(localePath('en', '/download/')).toBe('/en/download/');
  });
});
