import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Controller, Get, Module, type DynamicModule } from '@nestjs/common';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { HUB_EVENTS_CHANNEL } from '@gomfeed/contracts';
import { createHubApp } from '../../src/app-module.ts';
import { startHub } from '../../src/main.ts';
import { loadRuntimeConfig } from '../../src/platform/config.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { NotifyHub } from '../../src/platform/nest/notify-hub.ts';
import { findUnscopedRoutes } from '../../src/platform/nest/scope-guard.ts';
import { Browser, createWorkspace, HUB_ORIGIN, openEvents, signUp, startTestHub, testEnv, type TestHub } from './hub-client.ts';
import { ProbeModule } from './probe-module.ts';

let hub: TestHub;
let systemPool: pg.Pool;

/** A user with two workspaces, the second one created last (and so active in the session). */
async function ownerOfTwo(label: string) {
  const owner = await signUp(hub, label);
  const a = await createWorkspace(owner.browser, `${label} A`);
  const b = await createWorkspace(owner.browser, `${label} B`);
  return { owner, a, b };
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  hub = await startTestHub({ modules: [ProbeModule.register()] });
});

afterAll(async () => {
  await hub?.close();
  await systemPool?.end();
});

describe('route scopes', () => {
  it('leaves no route without exactly one access scope', () => {
    const problems = findUnscopedRoutes(hub.app.get(DiscoveryService), hub.app.get(MetadataScanner), hub.app.get(Reflector));
    expect(problems).toEqual([]);
  });

  it('refuses to boot an app with an unscoped route', async () => {
    @Controller('api/unscoped')
    class UnscopedController {
      @Get()
      open() {
        return { open: true };
      }
    }
    @Module({})
    class UnscopedModule {
      static register(): DynamicModule {
        return { module: UnscopedModule, controllers: [UnscopedController] };
      }
    }
    const config = loadRuntimeConfig(await testEnv());
    const logger = createLogger({ level: 'fatal' });
    const app = await createHubApp({ config, logger, modules: [UnscopedModule.register()] });
    try {
      await expect(app.init()).rejects.toThrow(/routes without an access scope: UnscopedController\.open/);
    } finally {
      await app.close().catch(() => undefined);
    }
  });
});

describe('tenant transactions over HTTP', () => {
  it('never shows one workspace the rows of another across 200 interleaved requests', async () => {
    const { owner, a, b } = await ownerOfTwo('interleave');
    const results = await Promise.all(
      Array.from({ length: 200 }, async (_, i) => {
        const ws = i % 2 === 0 ? a : b;
        const body = await owner.browser.getJson<{ rows: { workspace_id: string; bound: string }[] }>(`/api/w/${ws}/probe/visible`);
        return { ws, body };
      }),
    );
    for (const { ws, body } of results) {
      expect(body.rows).toEqual([{ workspace_id: ws, bound: ws }]);
    }
  });

  it('writes to the workspace in the path even when the session points at another one', async () => {
    const { owner, a, b } = await ownerOfTwo('two-tabs');
    // Tab A switched the shared session to A; tab B still edits B.
    expect((await owner.browser.post('/api/auth/organization/set-active', { organizationId: a })).status).toBe(200);
    const res = await owner.browser.request(`/api/w/${b}/settings/workspace`, { method: 'PATCH', json: { name: 'Edited in B' } });
    expect(res.status).toBe(200);
    const names = await systemPool.query<{ id: string; name: string }>('select id, name from organization where id = any($1)', [[a, b]]);
    expect(Object.fromEntries(names.rows.map((r) => [r.id, r.name]))).toEqual({ [a]: 'two-tabs A', [b]: 'Edited in B' });
  });

  it.each([
    ['TenantTx.tx on a route without a transaction', 'no-frame'],
    ['withTenant nested in the request transaction', 'nested'],
  ])('fails closed with a 500 for %s', async (_label, route) => {
    const owner = await signUp(hub, route);
    const ws = await createWorkspace(owner.browser, route);
    const res = await owner.browser.request(`/api/w/${ws}/probe/${route}`);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { code: 'INTERNAL', message: 'Internal error' } });
  });

  it('refuses a transaction kept past the end of its request', async () => {
    const owner = await signUp(hub, 'leak');
    const ws = await createWorkspace(owner.browser, 'Leak');
    expect((await owner.browser.post(`/api/w/${ws}/probe/leak`)).status).toBe(201);
    expect((await owner.browser.request(`/api/w/${ws}/probe/use-leak`)).status).toBe(500);
  });

  it('answers every one of 50 concurrent requests with a result or 503 when the pool has 3 connections', { timeout: 60_000 }, async () => {
    const small = await startTestHub({ env: { DB_POOL_MAX: '3' }, modules: [ProbeModule.register()] });
    try {
      const owner = await signUp(small, 'pool');
      const ws = await createWorkspace(owner.browser, 'Pool');
      const statuses = await Promise.all(
        Array.from({ length: 50 }, async () => {
          const res = await owner.browser.request(`/api/w/${ws}/probe/slow`);
          const body = (await res.json()) as { error?: { code: string } };
          if (res.status === 503) expect(body.error?.code).toBe('BUSY');
          return res.status;
        }),
      );
      expect(statuses.every((s) => s === 200 || s === 503)).toBe(true);
      expect(statuses).toContain(200);
    } finally {
      await small.close();
    }
  });
});

describe('CSRF', () => {
  async function signedIn() {
    const user = await signUp(hub, 'csrf');
    const ws = await createWorkspace(user.browser, 'Csrf');
    return { user, path: `/api/w/${ws}/probe/notify` };
  }

  it.each([
    ['a foreign Origin', { origin: 'https://evil.test' }],
    ['no Origin', { origin: '' }],
    ['Sec-Fetch-Site: cross-site', { 'sec-fetch-site': 'cross-site' }],
  ])('refuses a cookie-carrying POST with %s', async (_label, headers) => {
    const { user, path: route } = await signedIn();
    const res = await user.browser.post(route, {}, headers);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: { code: 'FORBIDDEN', message: 'Forbidden' } });
  });

  it.each(['text/plain', 'application/x-www-form-urlencoded'])('refuses a cookie-carrying %s body', async (type) => {
    const { user, path: route } = await signedIn();
    const res = await user.browser.post(route, {}, { 'content-type': type });
    expect(res.status).toBe(403);
  });

  it('refuses a better-auth sign-out from a foreign origin', async () => {
    const user = await signUp(hub, 'sign-out');
    expect((await user.browser.post('/api/auth/sign-out', {}, { origin: 'https://evil.test' })).status).toBe(403);
    expect((await user.browser.request('/api/me')).status).toBe(200);
  });

  it('lets a cookieless POST through to the scope guard', async () => {
    const res = await fetch(new URL(`/api/w/${crypto.randomUUID()}/probe/notify`, hub.url), {
      method: 'POST',
      headers: { origin: 'https://evil.test', 'content-type': 'text/plain' },
      body: '{}',
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: 'NEED_LOGIN' } });
  });
});

describe('errors', () => {
  it('rejects a body that does not match the schema with 400 BAD_INPUT', async () => {
    const owner = await signUp(hub, 'schema');
    const ws = await createWorkspace(owner.browser, 'Schema');
    const res = await owner.browser.post(`/api/w/${ws}/probe/notify`, { rollback: 'yes' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'BAD_INPUT' } });
  });

  it('rejects malformed JSON with 400 before routing', async () => {
    const raw = await fetch(new URL('/api/w/00000000-0000-4000-8000-000000000000/probe/notify', hub.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    expect(raw.status).toBe(400);
    expect(await raw.json()).toEqual({ error: { code: 'BAD_INPUT', message: 'Invalid request body' } });
  });

  it.each(['/api/khong-co', '/agent/v1/khong-co'])('answers %s with a JSON 404', async (route) => {
    const res = await fetch(new URL(route, hub.url));
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it('answers /healthz', async () => {
    const res = await fetch(new URL('/healthz', hub.url));
    expect(res.status).toBe(200);
  });

  it('sends anti-framing, nosniff and referrer headers on every response', async () => {
    for (const p of ['/healthz', '/api/me', '/w/x']) {
      const res = await fetch(new URL(p, hub.url));
      expect(res.headers.get('x-frame-options'), p).toBe('DENY');
      expect(res.headers.get('content-security-policy'), p).toBe("frame-ancestors 'none'");
      expect(res.headers.get('x-content-type-options'), p).toBe('nosniff');
      expect(res.headers.get('referrer-policy'), p).toBe('same-origin');
    }
  });
});

describe('hub events', () => {
  it('delivers committed events to the own workspace only, never rolled-back ones', async () => {
    const { owner, a, b } = await ownerOfTwo('events');
    const streamA = await openEvents(owner.browser, a);
    try {
      expect((await owner.browser.post(`/api/w/${b}/probe/notify`)).status).toBe(201);
      expect((await owner.browser.post(`/api/w/${a}/probe/notify`, { rollback: true })).status).toBe(500);
      expect((await owner.browser.post(`/api/w/${a}/probe/notify`)).status).toBe(201);
      // The first event A sees is its own committed one: B's and the rolled-back one never arrive.
      expect(await streamA.nextData()).toEqual({ type: 'resync', workspaceId: a });
      await expect(streamA.nextData(500)).rejects.toThrow(/no server-sent event/);
    } finally {
      await streamA.cancel();
    }
  });

  it('reconnects after losing LISTEN, sends resync and survives malformed payloads', async () => {
    const owner = await signUp(hub, 'reconnect');
    const ws = await createWorkspace(owner.browser, 'Reconnect');
    const stream = await openEvents(owner.browser, ws);
    try {
      await systemPool.query('select pg_notify($1, $2)', [HUB_EVENTS_CHANNEL, '{not json']);
      await systemPool.query('select pg_notify($1, $2)', [HUB_EVENTS_CHANNEL, JSON.stringify({ type: 'nope', workspaceId: ws })]);
      hub.app.get(NotifyHub).simulateConnectionLoss();
      expect(await stream.nextData()).toEqual({ type: 'resync', workspaceId: ws });
      // Still listening after the reconnect.
      expect((await owner.browser.post(`/api/w/${ws}/probe/notify`)).status).toBe(201);
      expect(await stream.nextData()).toEqual({ type: 'resync', workspaceId: ws });
    } finally {
      await stream.cancel();
    }
  });

  it('ends the stream of a member removed through better-auth', async () => {
    const owner = await signUp(hub, 'remover');
    const ws = await createWorkspace(owner.browser, 'Removal');
    const member = await signUp(hub, 'removed');
    await owner.browser.post('/api/auth/organization/invite-member', { email: member.email, role: 'viewer', organizationId: ws });
    const { rows } = await systemPool.query<{ id: string }>('select id from invitation where organization_id = $1 and email = $2', [ws, member.email]);
    expect((await member.browser.post('/api/auth/organization/accept-invitation', { invitationId: rows[0]!.id })).status).toBe(200);

    const stream = await openEvents(member.browser, ws);
    const removed = await owner.browser.post('/api/auth/organization/remove-member', { memberIdOrEmail: member.email, organizationId: ws });
    expect(removed.status).toBe(200);
    expect(await stream.nextData()).toMatchObject({ type: 'member.removed', workspaceId: ws, userId: member.userId });
    expect(await stream.next()).toBeNull();
  });
});

describe('the built SPA', () => {
  let spa: TestHub;

  beforeAll(async () => {
    const webDir = await mkdtemp(path.join(tmpdir(), 'hub-web-'));
    await mkdir(path.join(webDir, 'assets'));
    await writeFile(path.join(webDir, 'index.html'), '<!doctype html><div id="root"></div>');
    await writeFile(path.join(webDir, 'assets', 'app-abc123.js'), 'console.log(1)');
    await writeFile(path.join(webDir, 'favicon.svg'), '<svg/>');
    spa = await startTestHub({ env: { HUB_WEB_DIR: webDir } });
  });

  afterAll(async () => {
    await spa?.close();
  });

  it.each(['/', '/w/x/settings', '/sign-in'])('serves index.html without caching at %s', async (route) => {
    const res = await fetch(new URL(route, spa.url));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(await res.text()).toContain('id="root"');
  });

  it('serves hashed assets as immutable and a missing one as a plain 404', async () => {
    const asset = await fetch(new URL('/assets/app-abc123.js', spa.url));
    expect(asset.status).toBe(200);
    expect(asset.headers.get('cache-control')).toContain('immutable');
    const missing = await fetch(new URL('/assets/khong-co.js', spa.url));
    expect(missing.status).toBe(404);
    expect(await missing.text()).not.toContain('id="root"');
  });

  it('serves root files as is and keeps API misses as JSON', async () => {
    expect(await (await fetch(new URL('/favicon.svg', spa.url))).text()).toBe('<svg/>');
    const miss = await fetch(new URL('/api/khong-co', spa.url));
    expect(miss.status).toBe(404);
    expect(await miss.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });
});

describe('shutdown', () => {
  it('ends streams and long-polls and exits well before the grace period', { timeout: 30_000 }, async () => {
    const env = { ...(await testEnv()), PORT: '0', HOST: '127.0.0.1' };
    const running = await startHub(env, createLogger({ level: 'fatal' }));
    const target = { url: `http://127.0.0.1:${running.port}` } as TestHub;
    const owner = await signUp(target, 'shutdown');
    const ws = await createWorkspace(owner.browser, 'Shutdown');
    const stream = await openEvents(owner.browser, ws);
    const started = Date.now();
    const ended = (async () => {
      for (;;) if ((await stream.next(10_000)) === null) return null;
    })();
    await running.close();
    expect(await ended).toBeNull();
    expect(Date.now() - started).toBeLessThan(10_000);
    await expect(fetch(new URL('/healthz', target.url))).rejects.toThrow();
  });

  it('answers an open long-poll at once and new requests with 503 while draining', { timeout: 30_000 }, async () => {
    const draining = await startTestHub({ modules: [ProbeModule.register()] });
    try {
      const owner = await signUp(draining, 'drain');
      const ws = await createWorkspace(owner.browser, 'Drain');
      const poll = owner.browser.getJson<{ event: unknown }>(`/api/w/${ws}/probe/wait`);
      await new Promise((resolve) => setTimeout(resolve, 200));
      const started = Date.now();
      // The first step of app.close(): what the hub does on SIGTERM before the server stops.
      draining.app.get(NotifyHub).beforeApplicationShutdown();
      expect(await poll).toEqual({ event: null });
      expect(Date.now() - started).toBeLessThan(1000);
      const late = await fetch(new URL('/healthz', draining.url));
      expect(late.status).toBe(503);
      expect(late.headers.get('retry-after')).toBe('1');
      expect(await late.json()).toMatchObject({ error: { code: 'BUSY' } });
    } finally {
      await draining.close();
    }
  });
});
