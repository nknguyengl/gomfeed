import type { Breadcrumb, ErrorEvent } from '@sentry/nextjs';
import { describe, expect, it } from 'vitest';

import { scrubBreadcrumb, scrubEvent, scrubText, sentryOptions, stripQuery } from './error-reporting';

const TOKEN = 'reset-token-for-tests';
const CODE = 'oauth-code-7Q2W';

describe('error report scrubbing', () => {
  it('cuts the query and fragment off a URL', () => {
    expect(stripQuery(`https://gomfeed.example.com/reset-password?token=${TOKEN}`)).toBe('https://gomfeed.example.com/reset-password');
    expect(stripQuery('/invite/abc#code=1')).toBe('/invite/abc');
    expect(stripQuery('/w/1/leads')).toBe('/w/1/leads');
  });

  it('removes the query of every URL and path inside free text', () => {
    const scrubbed = scrubText(`Failed on /reset-password?token=${TOKEN} from https://gomfeed.example.com/sign-up?code=${CODE}&x=1 now`);
    expect(scrubbed).toBe('Failed on /reset-password from https://gomfeed.example.com/sign-up now');
  });

  it('reports an error on /reset-password?token=… without the token, cookies, credentials or body', () => {
    const event: ErrorEvent = {
      type: undefined,
      message: `render failed on https://gomfeed.example.com/reset-password?token=${TOKEN}`,
      user: { id: 'u1', ip_address: '203.0.113.9' },
      request: {
        url: `https://gomfeed.example.com/reset-password?token=${TOKEN}`,
        query_string: `token=${TOKEN}`,
        cookies: { 'better-auth.session_token': 'secret-cookie' },
        data: { password: 'hunter2hunter2' },
        headers: {
          cookie: 'better-auth.session_token=secret-cookie',
          Authorization: 'Bearer abc',
          Referer: `https://gomfeed.example.com/forgot-password?email=a@example.test`,
          'User-Agent': 'Mozilla/5.0',
        },
      },
      exception: { values: [{ type: 'TypeError', value: `cannot read token of /reset-password?token=${TOKEN}` }] },
      breadcrumbs: [
        { category: 'navigation', data: { from: '/forgot-password', to: `/reset-password?token=${TOKEN}` } },
        { category: 'console', message: 'Chào anh, bản nháp…' },
      ],
      contexts: { page: { href: `https://gomfeed.example.com/reset-password?token=${TOKEN}` } },
    };
    const out = scrubEvent(event);
    const serialized = JSON.stringify(out);
    for (const secret of [TOKEN, 'secret-cookie', 'hunter2', 'Bearer', 'a@example.test', '203.0.113.9', 'bản nháp']) {
      expect(serialized).not.toContain(secret);
    }
    expect(out.request).toEqual({
      url: 'https://gomfeed.example.com/reset-password',
      headers: { Referer: 'https://gomfeed.example.com/forgot-password', 'User-Agent': 'Mozilla/5.0' },
    });
    expect(out.exception?.values?.[0]?.value).toBe('cannot read token of /reset-password');
    expect(out.breadcrumbs).toEqual([{ category: 'navigation', data: { from: '/forgot-password', to: '/reset-password' } }]);
  });

  it('drops console breadcrumbs and bodies, and cuts queries from fetch breadcrumbs', () => {
    expect(scrubBreadcrumb({ category: 'console', message: 'post text' })).toBeNull();
    const crumb: Breadcrumb = {
      category: 'fetch',
      data: {
        url: `/api/auth/callback/google?code=${CODE}`,
        method: 'GET',
        status_code: 500,
        body: '{"draft":"x"}',
        headers: { Authorization: 'Bearer abc', accept: 'application/json' },
      },
    };
    expect(scrubBreadcrumb(crumb)).toEqual({
      category: 'fetch',
      data: { url: '/api/auth/callback/google', method: 'GET', status_code: 500, headers: { accept: 'application/json' } },
    });
  });

  it('collects no user, cookies, headers, bodies, queries or local variables, and traces nothing', () => {
    const options = sentryOptions('https://0123456789abcdef@o1.ingest.sentry.io/1');
    expect(options.dataCollection).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
    });
    expect(options).not.toHaveProperty('tracesSampleRate');
    expect(options).not.toHaveProperty('tracesSampler');
    expect(options.beforeSend).toBe(scrubEvent);
    expect(options.beforeBreadcrumb).toBe(scrubBreadcrumb);
  });
});
