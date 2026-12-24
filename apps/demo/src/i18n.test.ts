import { afterEach, describe, expect, it } from 'vitest';

import { DEMO_TEXT, keepLocale, loadMessages, openingLocale, sitePath } from './i18n';

const keys = (value: object, path = ''): string[] =>
  Object.entries(value).flatMap(([key, entry]) => (typeof entry === 'object' ? keys(entry as object, `${path}${key}.`) : [`${path}${key}`]));

afterEach(() => sessionStorage.clear());

describe('the demo’s words', () => {
  it('says the same things in both languages', () => {
    expect(keys(DEMO_TEXT.en)).toEqual(keys(DEMO_TEXT.vi));
  });

  it('reads the app’s own catalog', async () => {
    expect((await loadMessages('vi')).leads.title).toBe('Khách tiềm năng');
    expect((await loadMessages('en')).leads.title).toBe('Leads');
  });
});

describe('openingLocale', () => {
  it('takes the link’s language, then this tab’s, then Vietnamese', () => {
    expect(openingLocale('')).toBe('vi');
    keepLocale('en');
    expect(openingLocale('?lang=xx')).toBe('en');
    expect(openingLocale('?lang=vi')).toBe('vi');
  });
});

it('sends English visitors to the site’s English pages', () => {
  expect(sitePath('vi', '/download/')).toBe('/download/');
  expect(sitePath('en', '/download/')).toBe('/en/download/');
});
