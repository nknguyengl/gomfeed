import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestHub, type TestHub } from './hub-client.ts';

let hub: TestHub;

beforeAll(async () => {
  hub = await startTestHub();
});

afterAll(async () => {
  await hub?.close();
});

describe('support link', () => {
  it('is in /api/public-config when HUB_SUPPORT_URL is set, and null otherwise', async () => {
    const supportUrl = 'https://support.example.com/gomfeed-test';
    const withSupport = await startTestHub({ env: { HUB_SUPPORT_URL: supportUrl } });
    try {
      const res = await fetch(new URL('/api/public-config', withSupport.url));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ mail: false, supportUrl, socialProviders: [] });
    } finally {
      await withSupport.close();
    }
    expect(await (await fetch(new URL('/api/public-config', hub.url))).json()).toMatchObject({ supportUrl: null });
  });
});
