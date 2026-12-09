import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';

import { config, proxy } from './proxy';

/** The header Next forwards to the page for a request header the proxy set. */
const forwarded = (response: Response) => response.headers.get('x-middleware-request-x-url');

describe('proxy', () => {
  it('hands the page its path and query', () => {
    const response = proxy(new NextRequest('http://localhost:3200/w/ws-1/leads?lead=x&stage=pending'));
    expect(forwarded(response)).toBe('/w/ws-1/leads?lead=x&stage=pending');
  });

  it('replaces a value the client sent', () => {
    const response = proxy(new NextRequest('http://localhost:3200/w/ws-1', { headers: { 'x-url': 'https://evil.example/' } }));
    expect(forwarded(response)).toBe('/w/ws-1');
  });

  it('runs on pages but not on /api or built files', () => {
    const [matcher = ''] = config.matcher;
    const matches = (path: string) => new RegExp(`^${matcher}$`).test(path);
    expect(matches('/w/ws-1/sources')).toBe(true);
    expect(matches('/login')).toBe(true);
    expect(matches('/')).toBe(true);
    expect(matches('/api/me')).toBe(false);
    expect(matches('/api/auth/sign-in/email')).toBe(false);
    expect(matches('/_next/static/chunk.js')).toBe(false);
    expect(matches('/brand/google.svg')).toBe(false);
    expect(matches('/docs-search')).toBe(false);
    expect(matches('/docs/getting-started')).toBe(true);
    expect(matches('/download/mac')).toBe(false);
  });
});
