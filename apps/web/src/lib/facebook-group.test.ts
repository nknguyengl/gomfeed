import { describe, expect, it } from 'vitest';

import { facebookGroupOf } from './facebook-group';

describe('facebookGroupOf', () => {
  it('keeps the group part of a pasted link', () => {
    expect(facebookGroupOf('https://www.facebook.com/groups/banhangonline')).toBe('banhangonline');
    expect(facebookGroupOf('facebook.com/groups/banhangonline')).toBe('banhangonline');
    expect(facebookGroupOf('https://m.facebook.com/groups/123456789012345')).toBe('123456789012345');
    expect(facebookGroupOf('https://web.facebook.com/groups/hoi.chu.shop/')).toBe('hoi.chu.shop');
  });

  it('drops the query, the hash, a trailing slash and deeper paths', () => {
    expect(facebookGroupOf('https://www.facebook.com/groups/banhangonline/?ref=share&mibextid=abc')).toBe('banhangonline');
    expect(facebookGroupOf('https://www.facebook.com/groups/banhangonline/posts/987654321#top')).toBe('banhangonline');
    expect(facebookGroupOf('  https://facebook.com/groups/banhangonline/  ')).toBe('banhangonline');
  });

  it('keeps a plain id or short name as it is, trimmed', () => {
    expect(facebookGroupOf('banhangonline')).toBe('banhangonline');
    expect(facebookGroupOf(' 123456789012345 ')).toBe('123456789012345');
    expect(facebookGroupOf('')).toBe('');
  });

  it('leaves links that are not Facebook groups for the schema to refuse', () => {
    expect(facebookGroupOf('https://example.com/groups/banhangonline')).toBe('https://example.com/groups/banhangonline');
    expect(facebookGroupOf('https://notfacebook.com/groups/x')).toBe('https://notfacebook.com/groups/x');
    expect(facebookGroupOf('https://www.facebook.com/banhangonline')).toBe('https://www.facebook.com/banhangonline');
    expect(facebookGroupOf('https://www.facebook.com/groups/')).toBe('https://www.facebook.com/groups/');
    expect(facebookGroupOf('https://www.facebook.com/groups/feed/')).toBe('https://www.facebook.com/groups/feed/');
    expect(facebookGroupOf('https://www.facebook.com/groups/discover')).toBe('https://www.facebook.com/groups/discover');
  });

  it('never throws on a link cut short in the middle of an escape', () => {
    expect(facebookGroupOf('https://www.facebook.com/groups/%')).toBe('https://www.facebook.com/groups/%');
    expect(facebookGroupOf('https://www.facebook.com/groups/abc%E1%BB')).toBe('https://www.facebook.com/groups/abc%E1%BB');
  });
});
