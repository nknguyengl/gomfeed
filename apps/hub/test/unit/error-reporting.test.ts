import type { Breadcrumb, ErrorEvent } from '@sentry/node';
import { describe, expect, it } from 'vitest';
import { scrubBreadcrumb, scrubEvent, scrubText, stripQuery } from '../../src/platform/error-reporting.ts';

const TOKEN = 'reset-token-for-tests';
const CODE = 'oauth-code-7Q2W';

describe('error report scrubbing', () => {
  it('cuts the query and fragment off a URL', () => {
    expect(stripQuery(`https://gomfeed.example.com/reset-password?token=${TOKEN}`)).toBe('https://gomfeed.example.com/reset-password');
    expect(stripQuery('/invite/abc#code=1')).toBe('/invite/abc');
    expect(stripQuery('/api/w/1/leads')).toBe('/api/w/1/leads');
  });

  it('removes queries from URLs and paths inside free text, and masks secrets', () => {
    const text = `GET /reset-password?token=${TOKEN} failed; see https://gomfeed.example.com/api/auth/callback/google?code=${TOKEN}&state=s (key sk-abc123)`;
    const scrubbed = scrubText(text);
    expect(scrubbed).not.toContain(TOKEN);
    expect(scrubbed).not.toContain('sk-abc123');
    expect(scrubbed).toContain('GET /reset-password failed');
    expect(scrubbed).toContain('https://gomfeed.example.com/api/auth/callback/google ');
  });

  it('strips the request of a reset-password page down to method, path and safe headers', () => {
    const event: ErrorEvent = {
      type: undefined,
      message: `render failed for /reset-password?token=${TOKEN}`,
      user: { id: 'u1', email: 'a@example.test', ip_address: '203.0.113.9' },
      request: {
        method: 'POST',
        url: `https://gomfeed.example.com/api/auth/reset-password?token=${TOKEN}`,
        query_string: `token=${TOKEN}`,
        cookies: { 'better-auth.session_token': 'secret-cookie' },
        data: { newPassword: 'hunter2hunter2' },
        headers: {
          Cookie: 'better-auth.session_token=secret-cookie',
          authorization: 'Bearer abc',
          referer: `https://gomfeed.example.com/reset-password?token=${TOKEN}`,
          'user-agent': 'smoke',
        },
      },
      exception: { values: [{ type: 'Error', value: `bad link /invite/x?code=${CODE}` }] },
      extra: { body: 'draft text', url: `/sign-up?code=${CODE}` },
    };
    const out = scrubEvent(event);
    const serialized = JSON.stringify(out);
    expect(serialized).not.toContain(TOKEN);
    expect(serialized).not.toContain(CODE);
    expect(serialized).not.toContain('secret-cookie');
    expect(serialized).not.toContain('hunter2');
    expect(serialized).not.toContain('draft text');
    expect(serialized).not.toContain('Bearer');
    expect(out.user).toBeUndefined();
    expect(out.request).toEqual({
      method: 'POST',
      url: 'https://gomfeed.example.com/api/auth/reset-password',
      headers: { referer: 'https://gomfeed.example.com/reset-password', 'user-agent': 'smoke' },
    });
    expect(out.exception?.values?.[0]?.value).toBe('bad link /invite/x');
    expect(out.extra).toEqual({ url: '/sign-up' });
  });

  it('scrubs the breadcrumbs carried by an event', () => {
    const out = scrubEvent({
      type: undefined,
      breadcrumbs: [
        { category: 'console', message: 'draft: Chào anh, bên em có…' },
        { category: 'http', data: { url: `https://hub/invite/abc?code=${CODE}`, method: 'GET', status_code: 500 } },
      ],
    });
    expect(out.breadcrumbs).toEqual([{ category: 'http', data: { url: 'https://hub/invite/abc', method: 'GET', status_code: 500 } }]);
  });

  it('drops console breadcrumbs and bodies, and cuts queries from breadcrumb URLs', () => {
    expect(scrubBreadcrumb({ category: 'console', message: 'post text' })).toBeNull();
    const crumb: Breadcrumb = {
      category: 'fetch',
      message: `POST /api/auth/request-password-reset?x=${TOKEN}`,
      data: {
        url: `/api/auth/reset-password?token=${TOKEN}`,
        method: 'POST',
        body: '{"password":"x"}',
        request_body: 'draft',
        headers: { authorization: 'Bearer abc', accept: 'application/json' },
      },
    };
    expect(scrubBreadcrumb(crumb)).toEqual({
      category: 'fetch',
      message: 'POST /api/auth/request-password-reset',
      data: { url: '/api/auth/reset-password', method: 'POST', headers: { accept: 'application/json' } },
    });
  });
});
