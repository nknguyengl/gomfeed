import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { betterAuth } from 'better-auth';
import { toNodeHandler } from 'better-auth/node';
import express, { type NextFunction, type Request, type Response } from 'express';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadRuntimeConfig, type Env } from '../../src/platform/config.ts';
import { applyTrustProxy, clientIp, forwardClientIp } from '../../src/platform/nest/client-ip.ts';

function runtimeEnv(overrides: Env = {}): Env {
  return {
    DATABASE_URL: 'postgres://hub_app:app-pw-not-real@localhost:5432/hub',
    SYSTEM_DATABASE_URL: 'postgres://hub_system:sys-pw-not-real@localhost:5432/hub',
    HUB_KEK: randomBytes(32).toString('base64'),
    BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
    BETTER_AUTH_URL: 'http://localhost:3000',
    HUB_ARTIFACT_DIR: '/tmp/hub-artifacts',
    ...overrides,
  };
}

/** The address `clientIp` sees for one request from 127.0.0.1 carrying `forwardedFor`. */
async function seenIp(trustProxyValue: string | undefined, forwardedFor: string | undefined): Promise<string> {
  const config = loadRuntimeConfig(runtimeEnv({ HUB_TRUST_PROXY: trustProxyValue }));
  const app = express();
  applyTrustProxy(app, config.HUB_TRUST_PROXY);
  app.get('/', (req, res) => {
    res.send(clientIp(req));
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/`, { headers: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {} });
    return await res.text();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('HUB_TRUST_PROXY', () => {
  it('unset: ignores X-Forwarded-For and keeps the peer address', async () => {
    expect(loadRuntimeConfig(runtimeEnv()).HUB_TRUST_PROXY).toBeUndefined();
    expect(await seenIp(undefined, '203.0.113.7')).toBe('127.0.0.1');
  });

  it('a trusted peer: the client is the rightmost forwarded address that is not trusted', async () => {
    expect(await seenIp('loopback', '203.0.113.7')).toBe('203.0.113.7');
    expect(await seenIp('loopback, uniquelocal', '198.51.100.1, 203.0.113.7')).toBe('203.0.113.7');
    expect(await seenIp('127.0.0.1/32', '203.0.113.7')).toBe('203.0.113.7');
    expect(await seenIp('loopback', undefined)).toBe('127.0.0.1');
  });

  it('two loopback hops (a local share in front of the web server, which rewrites to the hub): the share\'s client', async () => {
    expect(await seenIp('loopback', '203.0.113.7, 127.0.0.1')).toBe('203.0.113.7');
    expect(await seenIp('loopback', '203.0.113.7, ::1')).toBe('203.0.113.7');
    // Only the web server on this machine: no remote client, and nothing to spoof from outside.
    expect(await seenIp('loopback', '127.0.0.1')).toBe('127.0.0.1');
  });

  it('a peer not in the list: X-Forwarded-For is ignored', async () => {
    expect(await seenIp('10.0.0.1', '203.0.113.7')).toBe('127.0.0.1');
    expect(await seenIp('uniquelocal', '203.0.113.7')).toBe('127.0.0.1');
  });

  it('a hop count trusts that many proxies', async () => {
    expect(loadRuntimeConfig(runtimeEnv({ HUB_TRUST_PROXY: '1' })).HUB_TRUST_PROXY).toBe(1);
    expect(await seenIp('1', '198.51.100.1, 203.0.113.7')).toBe('203.0.113.7');
  });

  it('refuses trusting every peer and malformed entries, naming only the variable', () => {
    for (const value of ['true', '*', '0', '10.0.0.0/33', 'fd00::/129', 'hub.example.com', '1.2.3.4/8/9', ' , ']) {
      expect(() => loadRuntimeConfig(runtimeEnv({ HUB_TRUST_PROXY: value })), value).toThrow(ConfigError);
    }
    expect(loadRuntimeConfig(runtimeEnv({ HUB_TRUST_PROXY: ' loopback , fd00::/8 ' })).HUB_TRUST_PROXY).toEqual(['loopback', 'fd00::/8']);
  });
});

/**
 * better-auth's own rate limiter (in memory, two sign-in attempts per minute) behind the same
 * middleware the hub mounts before its auth handler. Each request names the socket peer it comes
 * from in `x-test-peer`, which overrides the real peer (always 127.0.0.1 here).
 */
async function withAuthLimiter(trustProxyValue: string | undefined, run: (signIn: (peer: string, forwardedFor?: string) => Promise<number>) => Promise<void>): Promise<void> {
  const config = loadRuntimeConfig(runtimeEnv({ HUB_TRUST_PROXY: trustProxyValue }));
  const auth = betterAuth({
    secret: randomBytes(32).toString('hex'),
    baseURL: 'http://127.0.0.1',
    emailAndPassword: { enabled: true },
    rateLimit: { enabled: true, window: 60, max: 100, customRules: { '/sign-in/email': { window: 60, max: 2 } } },
    logger: { disabled: true },
  });
  const authHandler = toNodeHandler(auth);
  const app = express();
  applyTrustProxy(app, config.HUB_TRUST_PROXY);
  app.use((req: Request, _res: Response, next: NextFunction) => {
    const peer = req.headers['x-test-peer'];
    if (typeof peer === 'string') Object.defineProperty(req.socket, 'remoteAddress', { value: peer, configurable: true });
    next();
  });
  app.use((req: Request, res: Response) => {
    forwardClientIp(req);
    void authHandler(req, res);
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  try {
    const { port } = server.address() as AddressInfo;
    await run(async (peer, forwardedFor) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://127.0.0.1',
          connection: 'close',
          'x-test-peer': peer,
          ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}),
        },
        body: JSON.stringify({ email: 'nobody@example.test', password: 'not-the-password' }),
      });
      await res.arrayBuffer();
      return res.status;
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('better-auth rate limit address', () => {
  it('a hub reached directly: each peer has its own bucket, and a forged X-Forwarded-For changes nothing', async () => {
    await withAuthLimiter(undefined, async (signIn) => {
      expect(await signIn('198.51.100.10')).not.toBe(429);
      expect(await signIn('198.51.100.10', '203.0.113.1')).not.toBe(429);
      expect(await signIn('198.51.100.10', '203.0.113.2')).toBe(429);
      expect(await signIn('198.51.100.10')).toBe(429);
      expect(await signIn('198.51.100.20')).not.toBe(429);
    });
  });

  it('behind a trusted proxy: the forwarded client address picks the bucket', async () => {
    await withAuthLimiter('10.0.0.2', async (signIn) => {
      expect(await signIn('10.0.0.2', '203.0.113.1')).not.toBe(429);
      expect(await signIn('10.0.0.2', '203.0.113.1')).not.toBe(429);
      expect(await signIn('10.0.0.2', '203.0.113.1')).toBe(429);
      expect(await signIn('10.0.0.2', '203.0.113.2')).not.toBe(429);
      // A client spoofing an address chain still lands on the address the proxy appended.
      expect(await signIn('10.0.0.2', '203.0.113.2, 203.0.113.1')).toBe(429);
    });
  });
});
