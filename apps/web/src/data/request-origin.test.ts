import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const incoming = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock('next/headers', () => ({ headers: async () => incoming.headers }));

import { requestOrigin } from './request-origin';

const originFor = async (init: Record<string, string>) => {
  incoming.headers = new Headers(init);
  return (await requestOrigin())?.origin;
};

describe('requestOrigin', () => {
  it('takes the forwarded host and scheme a proxy sets, else the host itself', async () => {
    expect(await originFor({ host: 'gomfeed.test:3310' })).toBe('http://gomfeed.test:3310');
    expect(await originFor({ host: 'internal:3310', 'x-forwarded-host': 'gomfeed.example.com', 'x-forwarded-proto': 'https' })).toBe('https://gomfeed.example.com');
    expect(await originFor({ host: 'a', 'x-forwarded-host': 'gomfeed.example.com, proxy.internal', 'x-forwarded-proto': 'https,http' })).toBe('https://gomfeed.example.com');
  });

  it('gives nothing for a host a shell would read as more than a word', async () => {
    expect(await originFor({ host: 'gomfeed.example.com;id' })).toBeUndefined();
    expect(await originFor({ host: 'a', 'x-forwarded-host': 'evil.com$(id)' })).toBeUndefined();
    expect(await originFor({})).toBeUndefined();
  });
});
