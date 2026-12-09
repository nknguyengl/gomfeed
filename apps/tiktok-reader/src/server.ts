// The reader's HTTP side: one read at a time, a deadline per read, a daily ceiling, fixed error messages.
//   GET /search?q=<keyword>  → 200 { items, warnings } or { code, message }
//   GET /health              → 503 when a browser outlived its read and could not be killed; never touches TikTok
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { procBrowsers, type Browsers } from './browsers.ts';
import { checkQuery, ReadError, type Item, type ReadCode } from './parse.ts';

/** HTTP status and the fixed message of each error code. The message never carries a library's or the browser's text. */
export const ERRORS: Record<ReadCode, { status: number; message: string }> = {
  BAD_QUERY: { status: 400, message: 'The keyword is empty, too long or holds control characters.' },
  NEED_LOGIN: { status: 401, message: 'TikTok needs a new session for the reading account.' },
  BUSY: { status: 429, message: 'Another read is running.' },
  DAILY_LIMIT: { status: 429, message: "Today's reads are used up." },
  EMPTY: { status: 502, message: 'TikTok answered with an empty body; try again later.' },
  UPSTREAM: { status: 502, message: 'TikTok could not be read.' },
  TIMEOUT: { status: 504, message: 'The read took too long and was stopped.' },
};

/** What one read gives back. */
export type ReadResult = { ok: true; items: Item[]; warnings: string[]; videos?: number; pages?: number; read?: number } | { ok: false; code: ReadCode };

/** Runs one read for `q`; it must settle by `deadline` (epoch ms), or soon after when the read is killed. */
export type RunRead = (q: string, deadline: number) => Promise<ReadResult>;

/** Reads per Vietnamese day, counted in a file so a restart does not reset the day. */
export interface DayCounter {
  /** Takes one read of today's: false when the ceiling is reached (nothing is taken). */
  take(now: Date): boolean;
}

/** Last line of defence for the account: the hub keeps its own, lower ceiling. */
export const READS_PER_DAY = 60;
/** A whole read, search and comments, ends within this. */
export const READ_DEADLINE_MS = 90_000;

const vietnamDay = (now: Date): string => new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);

export function fileDayCounter(file: string, perDay: number = READS_PER_DAY): DayCounter {
  return {
    take(now) {
      const day = vietnamDay(now);
      let count = 0;
      try {
        const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { day?: string; reads?: number };
        if (saved.day === day && Number.isInteger(saved.reads)) count = saved.reads!;
      } catch {
        // no file yet, or unreadable: a new day
      }
      if (count >= perDay) return false;
      // Written aside and renamed: a crash mid-write cannot leave a file that reads back as a new day.
      const next = `${file}.next`;
      fs.writeFileSync(next, JSON.stringify({ day, reads: count + 1 }));
      fs.renameSync(next, file);
      return true;
    },
  };
}

export interface ReaderOptions {
  runRead: RunRead;
  days: DayCounter;
  /** False when no cookie file is mounted: every search answers `NEED_LOGIN` without reaching TikTok. */
  hasCookie: () => boolean;
  /** Browser processes in the container; swept before and after every read. */
  browsers?: Browsers;
  /**
   * Called when a browser survives the sweep after a read. The default exits, so the container's
   * restart policy starts a clean one: compose does not restart a container for being unhealthy.
   */
  onStuck?: () => void;
  deadlineMs?: number;
  log?: (line: string) => void;
  now?: () => number;
}

/** The HTTP server; `listen` is the caller's. */
export function createReader(options: ReaderOptions): Server {
  const deadlineMs = options.deadlineMs ?? READ_DEADLINE_MS;
  const browsers = options.browsers ?? { list: () => [], sweep: () => {} };
  const onStuck = options.onStuck ?? (() => process.exit(1));
  const now = options.now ?? Date.now;
  const log = options.log ?? ((line: string) => process.stdout.write(`${line}\n`));
  let busySince: number | null = null;

  const send = (res: import('node:http').ServerResponse, status: number, body: object) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  };
  const fail = (res: import('node:http').ServerResponse, code: ReadCode) => send(res, ERRORS[code].status, { code, message: ERRORS[code].message });

  const search = async (q: string): Promise<ReadResult> => {
    // The lock is released by this timer, not by the read: a browser that never answers cannot hold it.
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<ReadResult>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, code: 'TIMEOUT' }), deadlineMs);
    });
    try {
      return await Promise.race([options.runRead(q, now() + deadlineMs).catch((): ReadResult => ({ ok: false, code: 'UPSTREAM' })), timeout]);
    } finally {
      clearTimeout(timer);
    }
  };

  return createHttpServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://reader');
    if (req.method !== 'GET') return send(res, 405, { code: 'METHOD', message: 'Only GET is served.' });
    if (url.pathname === '/health') {
      const stuck = busySince === null && browsers.list().length > 0;
      return send(res, stuck ? 503 : 200, { ok: !stuck, busy: busySince !== null });
    }
    if (url.pathname !== '/search') return send(res, 404, { code: 'NOT_FOUND', message: 'No such path.' });
    let q: string;
    try {
      q = checkQuery(url.searchParams.get('q'));
    } catch (err) {
      return fail(res, err instanceof ReadError ? err.code : 'BAD_QUERY');
    }
    if (busySince !== null) return fail(res, 'BUSY');
    if (!options.hasCookie()) return fail(res, 'NEED_LOGIN');
    if (!options.days.take(new Date(now()))) return fail(res, 'DAILY_LIMIT');
    const started = now();
    busySince = started;
    browsers.sweep();
    void search(q).then((result) => {
      // A read that timed out leaves its browser running: the browser is not in the read's process group.
      browsers.sweep();
      busySince = null;
      if (browsers.list().length > 0) {
        log(JSON.stringify({ at: new Date(now()).toISOString(), code: 'STUCK', message: 'a browser survived SIGKILL; restarting' }));
        onStuck();
      }
      const line = { at: new Date(started).toISOString(), q, ms: now() - started, code: result.ok ? 'OK' : result.code };
      if (result.ok) {
        log(JSON.stringify({ ...line, videos: result.videos ?? null, pages: result.pages ?? null, read: result.read ?? null, items: result.items.length, warnings: result.warnings.length }));
        send(res, 200, { items: result.items, warnings: result.warnings });
      } else {
        log(JSON.stringify(line));
        fail(res, result.code);
      }
    });
  });
}

const READ_RUN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'read-run.ts');

/** Environment the read process gets: names it needs, never the cookie's value (only the file's path). */
const PASSED = ['PATH', 'HOME', 'LANG', 'TZ', 'CAMOUFOX_INSTALL_DIR', 'TIKTOK_PROXY', 'TIKTOK_COOKIE_FILE', 'TIKTOK_PROFILE_DIR'];

/**
 * Runs `read-run.ts` as the leader of its own process group. At the deadline the group gets SIGKILL
 * and the read answers `TIMEOUT` at once, without waiting for the browser to close. The browser has
 * its own group (Playwright starts it detached): `createReader` sweeps it. Its stderr, already
 * redacted, goes to the reader's log.
 */
export function processRunRead(log: (line: string) => void = (l) => process.stderr.write(`${l}\n`), script: string = READ_RUN): RunRead {
  return (q, deadline) =>
    new Promise((resolve) => {
      const env: NodeJS.ProcessEnv = { TIKTOK_READ_DEADLINE: String(deadline) };
      for (const name of PASSED) if (process.env[name] !== undefined) env[name] = process.env[name];
      const child = spawn(process.execPath, [script, q], { detached: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let settled = false;
      const settle = (result: ReadResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const kill = () => {
        try {
          if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
        } catch {
          // already gone
        }
      };
      const timer = setTimeout(() => {
        kill();
        settle({ ok: false, code: 'TIMEOUT' });
      }, Math.max(0, deadline - Date.now()));
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        for (const line of chunk.split('\n')) if (line.trim()) log(line.slice(0, 500));
      });
      child.on('error', () => settle({ ok: false, code: 'UPSTREAM' }));
      child.on('close', () => {
        kill();
        const last = out.trim().split('\n').pop() ?? '';
        try {
          settle(JSON.parse(last) as ReadResult);
        } catch {
          settle({ ok: false, code: 'UPSTREAM' });
        }
      });
    });
}

async function main(): Promise<void> {
  const proxy = process.env.TIKTOK_PROXY;
  if (!proxy || !/^socks5h:\/\/[^/]+:\d+$/.test(proxy)) {
    process.stderr.write('TIKTOK_PROXY must be set to socks5h://<host>:<port>: the reader never reads TikTok directly.\n');
    process.exit(2);
  }
  const cookieFile = process.env.TIKTOK_COOKIE_FILE ?? '/run/secrets/tiktok_cookie';
  process.env.TIKTOK_COOKIE_FILE = cookieFile;
  const profile = process.env.TIKTOK_PROFILE_DIR ?? '/profile';
  process.env.TIKTOK_PROFILE_DIR = profile;
  fs.mkdirSync(profile, { recursive: true });
  const server = createReader({
    runRead: processRunRead(),
    days: fileDayCounter(path.join(profile, 'reads-per-day.json')),
    hasCookie: () => fs.existsSync(cookieFile),
    browsers: procBrowsers(),
  });
  const port = Number(process.env.PORT ?? 8080);
  server.listen(port, () => process.stdout.write(`tiktok-reader listening on ${port}\n`));
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
