import { describe, expect, it } from 'vitest';

import { isWebUrl } from './web-url';

describe('isWebUrl', () => {
  it('accepts http and https links', () => {
    expect(isWebUrl('https://www.reddit.com/r/forhire/comments/abc')).toBe(true);
    expect(isWebUrl('http://example.com/post')).toBe(true);
  });

  it('rejects other schemes and text that is not a URL', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,<p>x</p>', 'vbscript:msgbox', 'ftp://example.com', '/relative', '']) {
      expect(isWebUrl(url)).toBe(false);
    }
  });
});
