import { describe, expect, it } from 'vitest';

import { DEFAULT_HUB_URL, parseHubUrl } from './hub-url';

describe('parseHubUrl', () => {
  it('falls back to the local hub when unset or blank', () => {
    expect(parseHubUrl(undefined)).toBe(DEFAULT_HUB_URL);
    expect(parseHubUrl('  ')).toBe(DEFAULT_HUB_URL);
  });

  it('keeps an http(s) origin, without a trailing slash', () => {
    expect(parseHubUrl('https://hub.example.com/')).toBe('https://hub.example.com');
    expect(parseHubUrl('http://10.0.0.2:3100')).toBe('http://10.0.0.2:3100');
  });

  it.each([
    ['another scheme', 'ftp://hub.example.com'],
    ['a path', 'http://hub.example.com/api'],
    ['a query', 'http://hub.example.com?x=1'],
    ['credentials', 'http://user:pass@hub.example.com'],
    ['not a URL', 'hub.example.com'],
  ])('refuses %s', (_label, value) => {
    expect(() => parseHubUrl(value)).toThrow();
  });
});
