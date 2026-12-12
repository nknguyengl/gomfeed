import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEFAULT_LOCALE, LOCALES, localePath } from './site-config';

const APP = path.join(import.meta.dirname, 'app');

/** The folder holding a language's pages: Vietnamese in the `(vi)` group at the root, the others under their code. */
const localeDir = (locale: string) => path.join(APP, locale === DEFAULT_LOCALE ? `(${locale})` : locale);
const read = (locale: string, file: string) => readFileSync(path.join(localeDir(locale), file), 'utf8');

/** Beside the language folders: the search index holding both languages, llms.txt and the share images, one per language. */
const SHARED_ROUTES = ['search.json', 'llms.txt', 'og'];
/** The files for every language: robots.txt, the sitemap listing both, and the one 404 page. */
const SHARED_FILES = ['robots.ts', 'sitemap.ts', 'global-not-found.tsx'];

describe('the pages of each language', () => {
  it.each(LOCALES)('%s has its front page, its download page and its guides, each rendered in that language', (locale) => {
    for (const file of ['(site)/layout.tsx', '(site)/page.tsx', '(site)/download/page.tsx', 'docs/layout.tsx', 'docs/[[...slug]]/page.tsx']) {
      const source = path.join(localeDir(locale), file);
      expect(existsSync(source), source).toBe(true);
    }
    expect(read(locale, '(site)/layout.tsx')).toContain(`<SiteRoot locale="${locale}">`);
    expect(read(locale, '(site)/page.tsx')).toContain(`setRequestLocale('${locale}')`);
    expect(read(locale, '(site)/download/page.tsx')).toContain(`setRequestLocale('${locale}')`);
    expect(read(locale, '(site)/download/page.tsx')).toContain(`downloadMetadata('${locale}')`);
    expect(read(locale, 'docs/layout.tsx')).toContain(`<DocsRoot locale="${locale}">`);
    expect(read(locale, 'docs/[[...slug]]/page.tsx')).toContain(`guideParams('${locale}')`);
  });

  it.each(LOCALES)('%s gives the front page and the guides each their own root, so their styles stay apart', (locale) => {
    expect(existsSync(path.join(localeDir(locale), 'layout.tsx'))).toBe(false);
  });

  it('keeps every page inside a language folder, so none renders without a language', () => {
    const folders = readdirSync(APP, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    expect(folders.sort()).toEqual([...LOCALES.map((l) => path.basename(localeDir(l))), ...SHARED_ROUTES].sort());
  });

  it('serves robots.txt, the sitemap and the 404 page once for both languages', () => {
    for (const file of SHARED_FILES) expect(existsSync(path.join(APP, file)), file).toBe(true);
  });

  it('serves Vietnamese at the root and the other languages under their code', () => {
    expect(localePath('vi', '/')).toBe('/');
    expect(localePath('vi', '/download/')).toBe('/download/');
    expect(localePath('en', '/')).toBe('/en/');
    expect(localePath('en', '/download/')).toBe('/en/download/');
  });
});
