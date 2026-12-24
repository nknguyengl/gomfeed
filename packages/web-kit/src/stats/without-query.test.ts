import { describe, expect, it } from 'vitest';

import { withoutQuery } from './without-query';

const SITE = 'https://gomfeed.com';

describe('withoutQuery', () => {
  it('keeps the path of the site’s own addresses and drops what the visitor typed', () => {
    const event = {
      event: '$pageview',
      properties: { $current_url: `${SITE}/demo/w/1/sources/?q=abc#row`, $session_entry_url: `${SITE}/demo/?lang=en`, $pathname: '/demo/w/1/sources/', $screen_width: 1440 },
    };
    expect(withoutQuery(event, SITE)).toEqual({
      event: '$pageview',
      properties: { $current_url: `${SITE}/demo/w/1/sources/`, $session_entry_url: `${SITE}/demo/`, $pathname: '/demo/w/1/sources/', $screen_width: 1440 },
    });
  });

  it('leaves another site’s address as it came', () => {
    const properties = { $referrer: 'https://search.example.com/?q=gomfeed', other: `${SITE}.example.com/?a=1` };
    expect(withoutQuery({ properties }, SITE).properties).toEqual(properties);
  });
});
