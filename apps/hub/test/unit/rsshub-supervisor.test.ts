import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { RsshubFeed, RsshubFetcher } from '../../src/modules/collect/adapters/rsshub-client.ts';
import { createRsshubSupervisor, workerEnv } from '../../src/modules/collect/adapters/rsshub-supervisor.ts';
import { prepareRsshubEnv } from '../../src/modules/collect/adapters/rsshub-client.ts';

const FAKE_WORKER = fileURLToPath(new URL('../fixtures/fake-rsshub-worker.mjs', import.meta.url));

let supervisor: RsshubFetcher | undefined;
afterEach(async () => {
  await supervisor?.close();
  supervisor = undefined;
});

const pidOf = (feed: RsshubFeed) => feed.items[0]!.guid;

describe('rsshub supervisor', () => {
  it('serves reads from one worker and maps a worker error to its code', async () => {
    supervisor = createRsshubSupervisor({ workerPath: FAKE_WORKER });
    const first = await supervisor.fetch('/a', 5);
    const second = await supervisor.fetch('/b', 5);
    expect(first.items[0]).toMatchObject({ guid: expect.stringMatching(/^facebook:\d+$/) });
    expect(first.title).toBe('Fake group');
    expect(pidOf(second)).toBe(pidOf(first));
    await expect(supervisor.fetch('/fail', 5)).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'no such group' });
  });

  it('a crash fails the pending read with UPSTREAM_BROKEN and the next read forks a new worker', async () => {
    supervisor = createRsshubSupervisor({ workerPath: FAKE_WORKER });
    const before = pidOf(await supervisor.fetch('/a', 5));
    await expect(supervisor.fetch('/crash', 5)).rejects.toMatchObject({ code: 'UPSTREAM_BROKEN', message: expect.stringContaining('exited') });
    const after = pidOf(await supervisor.fetch('/a', 5));
    expect(after).not.toBe(before);
  });

  // The timeout also covers forking the worker, which can take most of a second on a slow
  // Windows runner, so only the read that never answers may reach it.
  it('a hung read times out, and the worker is replaced', { timeout: 15_000 }, async () => {
    supervisor = createRsshubSupervisor({ workerPath: FAKE_WORKER, timeoutMs: 3_000 });
    const before = pidOf(await supervisor.fetch('/a', 5));
    await expect(supervisor.fetch('/hang', 5)).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(pidOf(await supervisor.fetch('/a', 5))).not.toBe(before);
  });

  it('a malformed reply fails its read at once, not at the timeout', async () => {
    supervisor = createRsshubSupervisor({ workerPath: FAKE_WORKER, timeoutMs: 60_000 });
    const started = Date.now();
    await expect(supervisor.fetch('/malformed', 5)).rejects.toMatchObject({ code: 'UPSTREAM_BROKEN', message: expect.stringContaining('malformed') });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect((await supervisor.fetch('/a', 5)).items).toHaveLength(1);
  });

  it('refuses reads after close instead of forking a new worker', async () => {
    supervisor = createRsshubSupervisor({ workerPath: FAKE_WORKER });
    await supervisor.fetch('/a', 5);
    await supervisor.close();
    await expect(supervisor.fetch('/a', 5)).rejects.toMatchObject({ code: 'UPSTREAM_BROKEN', message: expect.stringContaining('shutting down') });
  });

  it('the worker never sees the hub secrets', async () => {
    const saved = process.env.HUB_KEK;
    process.env.HUB_KEK = 'secret-key';
    try {
      supervisor = createRsshubSupervisor({ workerPath: FAKE_WORKER });
      expect((await supervisor.fetch('/a', 5)).items[0]).toMatchObject({ title: 'no-secret' });
    } finally {
      if (saved === undefined) delete process.env.HUB_KEK;
      else process.env.HUB_KEK = saved;
    }
  });
});

describe('rsshub environment', () => {
  it('keeps network settings only and silences RSSHub before import', () => {
    const env = workerEnv({ PATH: '/bin', HTTPS_PROXY: 'http://proxy', DATABASE_URL: 'postgres://x', HUB_KEK: 'k', FACEBOOK_COOKIE: 'c_user=1' });
    expect(env).toEqual({ PATH: '/bin', HTTPS_PROXY: 'http://proxy', LOGGER_LEVEL: 'off', NO_LOGFILES: 'true', FACEBOOK_COOKIE: '' });
    // RSSHub's own proxy settings reach the worker; other PROXY_* names do not.
    const proxied = workerEnv({ PROXY_URI: 'socks5h://tailscale:1055', PROXY_URL_REGEX: 'reddit\\.com', PROXY_STRATEGY: 'all', PROXY_SECRET: 's' });
    expect(proxied).toEqual({
      PROXY_URI: 'socks5h://tailscale:1055',
      PROXY_URL_REGEX: 'reddit\\.com',
      PROXY_STRATEGY: 'all',
      LOGGER_LEVEL: 'off',
      NO_LOGFILES: 'true',
      FACEBOOK_COOKIE: '',
    });
    const own: NodeJS.ProcessEnv = { FACEBOOK_COOKIE: 'c_user=1' };
    prepareRsshubEnv(own);
    expect(own).toEqual({ LOGGER_LEVEL: 'off', NO_LOGFILES: 'true', FACEBOOK_COOKIE: '' });
  });
});
