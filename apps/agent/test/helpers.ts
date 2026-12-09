// Test doubles: a fake hub on 127.0.0.1:0, a scripted command-host spawn, temp dirs and job fixtures.
import { generateKeyPairSync } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { MANIFEST_FILE, SIGNATURE_FILE, buildManifest, publicKeyHex, signDetached } from '../src/integrity.ts';
import type { SpawnFn, SpawnOptions, SpawnResult } from '../src/command-runner.ts';
import { resolvePaths, type AgentPaths } from '../src/paths.ts';

export const IDS = {
  agent: '0d0d0d0d-0000-4000-8000-00000000000d',
  workspace: '0a0a0a0a-0000-4000-8000-00000000000a',
  job: '0c0c0c0c-0000-4000-8000-00000000000c',
  job2: '0c0c0c0c-0000-4000-8000-0000000000c2',
  lease: '0e0e0e0e-0000-4000-8000-00000000000e',
  key: '0f0f0f0f-0000-4000-8000-00000000000f',
};
export const SECRET = `dev_${'s'.repeat(43)}`;
export const TOKEN = `enr_${'t'.repeat(40)}`;
export const PROFILE = 'Work 1';

export const readJob = (over: Record<string, unknown> = {}) => ({
  id: IDS.job,
  attempt: 1,
  leaseToken: IDS.lease,
  leaseUntil: '2026-11-25T10:00:00.000Z',
  profile: PROFILE,
  traceId: null,
  kind: 'read.feed',
  input: { feed: { source: 'facebook.group', group: '123456' }, limit: 20 },
  ...over,
});

export const writeJob = (over: Record<string, unknown> = {}) => ({
  ...readJob(),
  kind: 'write.comment',
  input: { platform: 'facebook', url: 'https://www.facebook.com/groups/1/posts/2', text: 'hello', idempotencyKey: IDS.key, account: 'alice' },
  ...over,
});

export const verifyJob = (over: Record<string, unknown> = {}) => ({ ...writeJob(), kind: 'verify.comment', ...over });

export const repliesJob = (over: Record<string, unknown> = {}) => ({
  ...readJob(),
  kind: 'read.replies',
  input: {
    platform: 'facebook',
    url: 'https://www.facebook.com/groups/1/posts/2',
    commentUrl: 'https://www.facebook.com/groups/1/posts/2/?comment_id=7',
    text: 'hello',
    account: 'alice',
  },
  ...over,
});

export interface HubRequest {
  method: string;
  path: string;
  auth: string | undefined;
  body: unknown;
}
/** `hang` keeps the response open until the hub closes (a long-poll that never answers). */
export type Reply = { status: number; body?: unknown } | 'hang';
export type HubHandler = (req: HubRequest) => Reply | Promise<Reply>;

export interface FakeHub {
  url: string;
  requests: HubRequest[];
  paths(): string[];
  setHandler(h: HubHandler): void;
  close(): Promise<void>;
}

export async function startFakeHub(handler: HubHandler): Promise<FakeHub> {
  let current = handler;
  const requests: HubRequest[] = [];
  const hanging = new Set<ServerResponse>();
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      let body: unknown = text;
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        // keep raw text
      }
      const entry: HubRequest = { method: req.method ?? '', path: (req.url ?? '').replace(/^\/agent\/v1/, ''), auth: req.headers.authorization, body };
      requests.push(entry);
      Promise.resolve(current(entry)).then(
        (reply) => {
          if (reply === 'hang') {
            hanging.add(res);
            return;
          }
          res.writeHead(reply.status, { 'content-type': 'application/json' });
          res.end(reply.body === undefined ? '' : JSON.stringify(reply.body));
        },
        (err: unknown) => {
          res.writeHead(500);
          res.end(String(err));
        },
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    paths: () => requests.map((r) => `${r.method} ${r.path}`),
    setHandler(h) {
      current = h;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const res of hanging) res.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export const ok = (body: unknown = {}): Reply => ({ status: 200, body });
export const err = (status: number, code = 'INTERNAL', message = 'nope'): Reply => ({ status, body: { error: { code, message } } });
export const lease = (cancel = false) => ok({ leaseUntil: '2026-11-25T10:01:30.000Z', cancel });
export const poll = (job: unknown = null, extra: Record<string, unknown> = {}) => ok({ job, minVersion: '0.1.0', rotate: false, ...extra });

export interface SpawnCall {
  cmd: string;
  args: string[];
  opts: SpawnOptions;
}

/** A spawn that never starts a process: it records the call and answers like the command host would. */
export function fakeSpawn(answer: (call: SpawnCall) => SpawnResult | Promise<SpawnResult> = () => envelope([{ id: 1 }])): { spawn: SpawnFn; calls: SpawnCall[] } {
  const calls: SpawnCall[] = [];
  return {
    calls,
    spawn: async (cmd, args, opts) => {
      const call = { cmd, args, opts };
      calls.push(call);
      return answer(call);
    },
  };
}

export const envelope = (data: unknown, exitCode = 0): SpawnResult => ({
  exitCode,
  stdout: JSON.stringify({ ok: exitCode === 0, data }),
  stderr: '',
  timedOut: false,
  aborted: false,
});

/** Resolves as `aborted` only when the job's signal aborts, like a child that is killed. */
export const blockUntilAborted = ({ opts }: SpawnCall): Promise<SpawnResult> =>
  new Promise((resolve) => {
    const done = () => resolve({ exitCode: null, stdout: '', stderr: '', timedOut: false, aborted: true });
    if (opts.signal?.aborted) done();
    else opts.signal?.addEventListener('abort', done, { once: true });
  });

export function tempDir(prefix = 'agent-test-'): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Paths rooted in `dir`. */
export function testPaths(dir: string): AgentPaths {
  return resolvePaths({ env: { GOMFEED_AGENT_HOME: join(dir, 'data') }, platform: process.platform, home: join(dir, 'home') });
}

export async function waitFor(cond: () => boolean, ms = 3_000): Promise<void> {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** A fresh ed25519 key pair for signing test releases; never a real release key. */
export function testReleaseKey(): { pem: string; pub: string } {
  const pem = String(generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }));
  return { pem, pub: publicKeyHex(pem) };
}

/**
 * Writes `files` into `<root>/<version>` with a manifest signed by `pem`, as a release build would.
 * Files whose name is `node` get the execute bit.
 */
export function writeSignedVersion(root: string, version: string, platform: string, pem: string, files: Record<string, string> = { 'agent.mjs': `// agent ${version}\n`, node: '#!/bin/sh\n', 'browser-commands/index.js': '{}\n' }): string {
  const dir = join(root, version);
  for (const [rel, content] of Object.entries(files)) {
    const file = join(dir, ...rel.split('/'));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content, { mode: rel === 'node' ? 0o755 : 0o644 });
  }
  const manifest = buildManifest(dir, { version, platform });
  writeFileSync(join(dir, MANIFEST_FILE), manifest);
  writeFileSync(join(dir, SIGNATURE_FILE), signDetached(manifest, pem));
  return dir;
}
