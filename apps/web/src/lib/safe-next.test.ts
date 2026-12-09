import { describe, expect, it } from 'vitest';

import { authTarget, safeNext } from './safe-next';

describe('safeNext', () => {
  it('keeps same-origin paths with their query and hash', () => {
    expect(safeNext('/w/abc/settings/members')).toBe('/w/abc/settings/members');
    expect(safeNext('/invite/xyz?from=mail#top')).toBe('/invite/xyz?from=mail#top');
    expect(safeNext('/w/abc/leads?lead=1&stage=pending')).toBe('/w/abc/leads?lead=1&stage=pending');
  });

  it.each([
    ['protocol-relative', '//evil.com'],
    ['protocol-relative without host dot', '//evil'],
    ['backslash after the slash', '/\\evil.com'],
    ['encoded tab before a slash', '/%09/evil.com'],
    ['raw tab before a slash', '/\t/evil.com'],
    ['encoded backslash', '/%5Cevil.com'],
    ['encoded second slash', '/%2F/evil.com'],
    ['absolute URL', 'https://evil.com/'],
    ['scheme', 'javascript:alert(1)'],
    ['relative path', 'w/abc'],
    ['broken percent encoding', '/%E0%A4%A'],
  ])('rejects %s', (_label, value) => {
    expect(safeNext(value)).toBe('/');
  });

  it('falls back to / for a missing or non-string value', () => {
    expect(safeNext(undefined)).toBe('/');
    expect(safeNext(42)).toBe('/');
    expect(safeNext(null)).toBe('/');
  });

  it('normalizes dot segments without leaving the origin', () => {
    expect(safeNext('/a/../b')).toBe('/b');
  });

  it.each(['/..//evil.com', '/.//evil.com', '/a/..//evil.com', '/%2e%2e//evil.com'])(
    'rejects %s, which dot segments collapse into a protocol-relative URL',
    (value) => {
      expect(safeNext(value)).toBe('/');
    },
  );
});

describe('authTarget', () => {
  it('keeps a page of the app, query and all', () => {
    expect(authTarget('/w/ws-1/leads?lead=x')).toBe('/w/ws-1/leads?lead=x');
  });

  it.each(['/login', '/login?next=/w', '/sign-up', '/sign-up#top', '/forgot-password', '/reset-password?token=t', '/', '/?ref=x', 'https://evil.example/'])('goes into the app instead of %s', (value) => {
    expect(authTarget(value)).toBe('/app');
  });
});
