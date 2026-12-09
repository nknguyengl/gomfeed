import { fork, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RsshubFetchError, type RsshubFeed, type RsshubFetcher } from './rsshub-client.ts';
import { WorkerReply } from './rsshub-worker-protocol.ts';

/** The worker beside this file, with this file's extension (`.ts` from source, `.js` once built). */
const DEFAULT_WORKER = (() => {
  const self = fileURLToPath(import.meta.url);
  return path.join(path.dirname(self), `rsshub-worker${path.extname(self)}`);
})();

/**
 * Variables the worker may see: what a network client needs, never the hub's DSNs or keys, but for
 * the one key of a read the hub's own routes make (`HUB_YOUTUBE_API_KEY`) and the address of the
 * TikTok reader (`HUB_TIKTOK_READER_URL`).
 * RSSHub ignores HTTP(S)_PROXY and reads its own `PROXY_URI` (http, https or socks5), `PROXY_URL_REGEX`
 * (which URLs go through it) and `PROXY_STRATEGY` (`all` or `on_retry`).
 */
const PASSED_ENV = [
  'PATH',
  'HOME',
  'TZ',
  'LANG',
  'NODE_EXTRA_CA_CERTS',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'PROXY_URI',
  'PROXY_URL_REGEX',
  'PROXY_STRATEGY',
  'HUB_YOUTUBE_API_KEY',
  'HUB_TIKTOK_READER_URL',
];

export function workerEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of PASSED_ENV) if (source[name] !== undefined) env[name] = source[name];
  // Read by RSSHub at import time; the worker sets them again before importing.
  env.LOGGER_LEVEL = 'off';
  env.NO_LOGFILES = 'true';
  env.FACEBOOK_COOKIE = '';
  return env;
}

export interface RsshubSupervisorOptions {
  /** Script to fork; tests pass a fake worker. */
  workerPath?: string;
  /** A read that takes longer kills the worker (a hung route would block every later read). */
  timeoutMs?: number;
}

/** The `id` of a worker message, when it has a usable one. */
function replyId(raw: unknown): number | null {
  const id = typeof raw === 'object' && raw !== null && 'id' in raw ? raw.id : null;
  return typeof id === 'number' && Number.isInteger(id) ? id : null;
}

interface Pending {
  /** The worker serving the read: only its own exit may fail it. */
  worker: ChildProcess;
  resolve(feed: RsshubFeed): void;
  reject(err: Error): void;
  timer: NodeJS.Timeout;
}

/**
 * RSSHub in a child process. One worker serves every read; when it dies, the reads it was serving
 * fail with UPSTREAM_BROKEN and the next read forks a fresh one.
 */
export function createRsshubSupervisor(options: RsshubSupervisorOptions = {}): RsshubFetcher {
  const workerPath = options.workerPath ?? DEFAULT_WORKER;
  const timeoutMs = options.timeoutMs ?? 120_000;
  const pending = new Map<number, Pending>();
  let child: ChildProcess | null = null;
  let nextId = 0;
  // Set by close(): a read arriving during shutdown must not fork a worker the exit leaves behind.
  let closed = false;

  const failAll = (worker: ChildProcess, err: RsshubFetchError) => {
    for (const [id, p] of pending) {
      if (p.worker !== worker) continue;
      clearTimeout(p.timer);
      pending.delete(id);
      p.reject(err);
    }
  };

  const start = (): ChildProcess => {
    const worker = fork(workerPath, [], {
      env: workerEnv(),
      // Not the hub's flags (inspector, test loaders): the worker runs as plain node.
      execArgv: [],
      cwd: os.tmpdir(),
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      serialization: 'json',
    });
    worker.on('message', (raw: unknown) => {
      const reply = WorkerReply.safeParse(raw);
      // A reply that names its read but does not parse fails that read now, not at the timeout.
      const id = reply.success ? reply.data.id : replyId(raw);
      const p = id === null ? undefined : pending.get(id);
      if (id === null || !p) return;
      clearTimeout(p.timer);
      pending.delete(id);
      if (!reply.success) p.reject(new RsshubFetchError('UPSTREAM_BROKEN', 'The read worker sent a malformed reply'));
      else if (reply.data.ok) p.resolve({ ...(reply.data.title ? { title: reply.data.title } : {}), items: reply.data.items });
      else p.reject(new RsshubFetchError(reply.data.code, reply.data.message));
    });
    const gone = (detail: string) => {
      if (child === worker) child = null;
      failAll(worker, new RsshubFetchError('UPSTREAM_BROKEN', `The read worker ${detail}`));
    };
    worker.on('exit', (code, signal) => gone(`exited (${signal ?? `code ${code}`})`));
    worker.on('error', (err) => {
      gone(`failed: ${err.message}`);
      worker.kill('SIGKILL');
    });
    return worker;
  };

  return {
    fetch(routePath, limit) {
      if (closed) return Promise.reject(new RsshubFetchError('UPSTREAM_BROKEN', 'The reader is shutting down'));
      child ??= start();
      const worker = child;
      const id = nextId++;
      return new Promise<RsshubFeed>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new RsshubFetchError('TIMEOUT', `The reader did not answer within ${timeoutMs / 1000}s`));
          // The worker may be stuck in a route; the next read gets a fresh one.
          if (child === worker) child = null;
          worker.kill('SIGKILL');
        }, timeoutMs);
        pending.set(id, { worker, resolve, reject, timer });
        worker.send({ id, path: routePath, limit }, (err) => {
          if (err) worker.kill('SIGKILL');
        });
      });
    },

    async close() {
      closed = true;
      const worker = child;
      child = null;
      if (!worker || worker.exitCode !== null || worker.signalCode !== null) return;
      const exited = new Promise<void>((resolve) => worker.once('exit', () => resolve()));
      worker.kill('SIGTERM');
      const timer = setTimeout(() => worker.kill('SIGKILL'), 5_000);
      await exited;
      clearTimeout(timer);
    },
  };
}
