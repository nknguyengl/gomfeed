// The installed Google Chrome, run with a profile directory of the agent's own and a debugging port on
// loopback. A job either attaches to a window that is already open for the profile (one the member opened
// with `gomfeed profile open`, never closed by the job) or starts Chrome itself and closes it at the end.
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { hostname, uptime } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { ProfileName } from '@gomfeed/contracts/agent';
import { EXIT, HostError } from './host-error.ts';

export interface ChromeLocateEnv {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  exists?: (path: string) => boolean;
}

/** Where Chrome is installed; `GOMFEED_CHROME_PATH` wins. `null` when it is not there. */
export function findChrome({ platform, env, home, exists = existsSync }: ChromeLocateEnv): string | null {
  const override = env.GOMFEED_CHROME_PATH?.trim();
  if (override) return exists(override) ? override : null;
  const candidates: string[] = [];
  if (platform === 'darwin') {
    const app = 'Google Chrome.app/Contents/MacOS/Google Chrome';
    candidates.push(posix.join('/Applications', app), posix.join(home, 'Applications', app));
  } else if (platform === 'win32') {
    const exe = win32.join('Google', 'Chrome', 'Application', 'chrome.exe');
    for (const root of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA ?? win32.join(home, 'AppData', 'Local')]) {
      if (root?.trim()) candidates.push(win32.join(root.trim(), exe));
    }
  } else {
    candidates.push('/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/opt/google/chrome/chrome');
  }
  return candidates.find((p) => exists(p)) ?? null;
}

export const chromeMissing = () =>
  new HostError('NEED_SETUP', 'Google Chrome is not installed', EXIT.CONFIG, 'Install Google Chrome, or set GOMFEED_CHROME_PATH to its executable');

/** Names Windows will not use for a folder (`CON`, `NUL.txt`), and names ending in a dot or space, which it trims. */
const WINDOWS_UNSAFE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$|[. ]$/i;

/** Why `profile` cannot name a Chrome profile folder on any OS, or null when it can. */
export function profileFolderProblem(profile: string): string | null {
  if (!ProfileName.safeParse(profile).success) return `not a profile name: ${JSON.stringify(profile)}`;
  if (WINDOWS_UNSAFE.test(profile)) return `profile name ${JSON.stringify(profile)} cannot be a folder name on Windows (a reserved name, or one ending in a dot or space)`;
  return null;
}

/** `<browsersDir>/<profile>`: the profile's own Chrome data directory, cookies and logins included. */
export function profileDir(browsersDir: string, profile: string, platform: NodeJS.Platform = process.platform): string {
  const problem = profileFolderProblem(profile);
  if (problem) throw new HostError('BAD_INPUT', problem, EXIT.GENERIC);
  return (platform === 'win32' ? win32 : posix).join(browsersDir, profile);
}

/**
 * Chrome's command line. The debugging port is picked by Chrome (`0`) and listens on loopback only.
 * `--enable-automation` is never added, and since an open debugging port alone makes Chrome set
 * `navigator.webdriver` (sites such as X then refuse to sign in), the AutomationControlled feature is
 * turned off, so the window and the pages look like an ordinary Chrome.
 */
export function chromeArgs(userDataDir: string, startUrl = 'about:blank'): string[] {
  return [
    `--user-data-dir=${userDataDir}`,
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    '--disable-blink-features=AutomationControlled',
    '--no-first-run',
    '--no-default-browser-check',
    startUrl,
  ];
}

/** File Chrome writes into the data directory once its debugging port is open: the port, then the path. */
export const ACTIVE_PORT_FILE = 'DevToolsActivePort';

export function readActivePort(userDataDir: string): { port: number; path: string } | null {
  let text: string;
  try {
    text = readFileSync(join(userDataDir, ACTIVE_PORT_FILE), 'utf8');
  } catch {
    return null;
  }
  const [portLine, path] = text.split(/\r?\n/);
  const port = Number(portLine);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535 || !path?.startsWith('/devtools/browser/')) return null;
  return { port, path };
}

export type FetchFn = (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/**
 * The profile's debugging endpoint (`http://127.0.0.1:<port>`) when a Chrome is listening on it, else null.
 * The browser id in the file must match the one answering, so a port reused by something else never counts.
 */
export async function liveEndpoint(userDataDir: string, fetchFn: FetchFn = fetch as FetchFn): Promise<string | null> {
  const active = readActivePort(userDataDir);
  if (!active) return null;
  const base = `http://127.0.0.1:${active.port}`;
  try {
    const res = await fetchFn(`${base}/json/version`, { signal: AbortSignal.timeout(1_500) });
    if (!res.ok) return null;
    const ws = (await res.json()) as { webSocketDebuggerUrl?: unknown };
    return typeof ws.webSocketDebuggerUrl === 'string' && ws.webSocketDebuggerUrl.endsWith(active.path) ? base : null;
  } catch {
    return null;
  }
}

/**
 * Whether the Chrome at `endpoint` shows a window. On macOS closing the last window leaves Chrome running
 * with its debugging port open, but CDP then reports no default context: reading cookies or attaching
 * Playwright fails with "Browser context management is not supported" until a window opens again.
 * True when the answer cannot be read, so only a Chrome known to be windowless counts.
 */
export async function hasWindow(endpoint: string, fetchFn: FetchFn = fetch as FetchFn): Promise<boolean> {
  try {
    const res = await fetchFn(`${endpoint}/json/list`, { signal: AbortSignal.timeout(1_500) });
    if (!res.ok) return true;
    const targets = await res.json();
    return !Array.isArray(targets) || targets.some((t) => (t as { type?: unknown }).type === 'page');
  } catch {
    return true;
  }
}

export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** When this machine booted, in minutes: a lock written before the last reboot names a pid that may now be another process. */
export const bootMinute = (): number => Math.round((Date.now() - uptime() * 1000) / 60_000);

/** No command runs this long (a write gets 2 minutes), so an older lock was left by a run that is gone. */
export const LOCK_MAX_AGE_MS = 30 * 60_000;

export interface LockOptions {
  alive?: (pid: number) => boolean;
  boot?: number;
  now?: number;
}

/**
 * Takes `<browsersDir>/<profile>.lock` for one command run, or fails with BUSY while another run that is
 * still alive holds it. The lock holds `<pid> <boot minute>`; one written before a reboot, older than any
 * run, or naming a dead pid is taken over. Returns the release function.
 */
export function lockProfile(browsersDir: string, profile: string, o: LockOptions = {}): () => void {
  const file = `${profileDir(browsersDir, profile)}.lock`;
  const boot = o.boot ?? bootMinute();
  const mine = `${process.pid} ${boot}`;
  mkdirSync(browsersDir, { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeFileSync(file, mine, { flag: 'wx', mode: 0o600 });
      return () => {
        try {
          if (readFileSync(file, 'utf8') === mine) rmSync(file, { force: true });
        } catch {
          // Already gone.
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      let text: string;
      let age: number;
      try {
        text = readFileSync(file, 'utf8').trim();
        age = (o.now ?? Date.now()) - statSync(file).mtimeMs;
      } catch (readErr) {
        if ((readErr as NodeJS.ErrnoException).code === 'ENOENT') continue; // Released meanwhile: try again.
        throw readErr;
      }
      const [pidText, bootText] = text.split(' ');
      const holder = Number(pidText);
      // Empty for a moment while another run writes it.
      if (!text && age < 5_000) throw new HostError('BUSY', `profile ${profile} is in use by another command`, EXIT.TEMPFAIL);
      const sameBoot = bootText === undefined || Math.abs(Number(bootText) - boot) <= 2;
      if (Number.isInteger(holder) && holder > 0 && sameBoot && age < LOCK_MAX_AGE_MS && (o.alive ?? isAlive)(holder)) {
        throw new HostError('BUSY', `profile ${profile} is in use by another command (pid ${holder})`, EXIT.TEMPFAIL);
      }
      rmSync(file, { force: true });
    }
  }
  throw new HostError('BUSY', `could not lock profile ${profile}`, EXIT.TEMPFAIL);
}

export interface HoldsOptions {
  platform?: NodeJS.Platform;
  alive?: (pid: number) => boolean;
  host?: string;
}

/**
 * Whether a Chrome is running on this profile directory, from Chrome's own lock: `SingletonLock`
 * (a link to `<host>-<pid>`) on macOS and Linux, `lockfile` (held open) on Windows. Lets a command tell a
 * Chrome that is slow to answer from no Chrome at all, so it never starts a second one on the profile.
 */
export function chromeHoldsProfile(userDataDir: string, o: HoldsOptions = {}): boolean {
  if ((o.platform ?? process.platform) === 'win32') {
    const file = join(userDataDir, 'lockfile');
    if (!existsSync(file)) return false;
    try {
      closeSync(openSync(file, 'r+'));
      return false;
    } catch (err) {
      return ['EBUSY', 'EPERM', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '');
    }
  }
  let target: string;
  try {
    target = readlinkSync(join(userDataDir, 'SingletonLock'));
  } catch {
    return false;
  }
  const dash = target.lastIndexOf('-');
  const pid = Number(target.slice(dash + 1));
  // A lock from another machine (a synced folder) is Chrome's to judge.
  if (dash <= 0 || target.slice(0, dash) !== (o.host ?? hostname()) || !Number.isInteger(pid) || pid <= 0) return false;
  return (o.alive ?? isAlive)(pid);
}

/** Polls for the profile's endpoint until `ms` runs out: a Chrome that holds the profile may still be starting. */
async function waitForEndpoint(userDataDir: string, fetchFn: FetchFn | undefined, ms: number, pollMs = 200): Promise<string | null> {
  const deadline = Date.now() + ms;
  for (;;) {
    const endpoint = await liveEndpoint(userDataDir, fetchFn);
    if (endpoint || Date.now() >= deadline) return endpoint;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

const chromeNotAnswering = (profile: string) =>
  new HostError(
    'BUSY',
    `a Chrome is running on profile ${profile} but does not answer on its debugging port`,
    EXIT.TEMPFAIL,
    `Close that profile's Chrome window; the next job opens it again`,
  );

/**
 * The profile's endpoint: the one answering now, or, while Chrome holds the profile but does not answer
 * yet, the one it opens within `waitMs`. Null when no Chrome runs on the profile; BUSY when one runs but
 * never answers, since starting another would only hand off to it.
 */
async function findEndpoint(userDataDir: string, profile: string, o: { fetch?: FetchFn; holds?: HoldsOptions; waitMs?: number }): Promise<string | null> {
  const endpoint = await liveEndpoint(userDataDir, o.fetch);
  if (endpoint || !chromeHoldsProfile(userDataDir, o.holds)) return endpoint;
  const later = await waitForEndpoint(userDataDir, o.fetch, o.waitMs ?? 10_000);
  if (later) return later;
  throw chromeNotAnswering(profile);
}

/**
 * Marks a Chrome that a command started. It stays while that Chrome runs: when the command died before
 * closing it, the next command (holding the lock, so the first one is gone) finds the marker and closes
 * that window as its own. `gomfeed profile open` removes it, so a window the member keeps is never closed.
 */
export const ownerMarker = (browsersDir: string, profile: string) => `${profileDir(browsersDir, profile)}.job-chrome`;

export type SpawnChrome = (file: string, args: string[], opts: { detached: boolean }) => ChildProcess;

const defaultSpawnChrome: SpawnChrome = (file, args, { detached }) =>
  nodeSpawn(file, args, { detached, stdio: detached ? 'ignore' : ['ignore', 'ignore', 'pipe'], windowsHide: false });

export interface StartOptions {
  chromePath: string;
  userDataDir: string;
  startUrl?: string;
  /** True for a window that must outlive this process (`gomfeed profile open`). */
  detached?: boolean;
  spawn?: SpawnChrome;
  fetch?: FetchFn;
  /** How long Chrome gets to open its port. */
  readyMs?: number;
  pollMs?: number;
  /** Told about the Chrome as soon as it is spawned, so a stop during the start can end it. */
  onSpawn?: (child: ChildProcess) => void;
}

export interface StartedChrome {
  endpoint: string;
  child: ChildProcess;
}

/**
 * Starts Chrome on the profile directory and waits for its debugging endpoint. Only for a profile no
 * Chrome holds (see `chromeHoldsProfile`): the port file of the one running would be removed.
 */
export async function startChrome(o: StartOptions): Promise<StartedChrome> {
  mkdirSync(o.userDataDir, { recursive: true });
  // A file left by a Chrome that is gone would be read as the new one's port.
  rmSync(join(o.userDataDir, ACTIVE_PORT_FILE), { force: true });
  const child = (o.spawn ?? defaultSpawnChrome)(o.chromePath, chromeArgs(o.userDataDir, o.startUrl), { detached: o.detached ?? false });
  o.onSpawn?.(child);
  let stderr = '';
  let exited: string | null = null;
  let exitCode: number | null = null;
  child.stderr?.setEncoding('utf8').on('data', (d: string) => {
    if (stderr.length < 16_384) stderr += d;
  });
  child.once('exit', (code, signal) => {
    exited = `exited with ${code ?? signal}`;
    exitCode = code;
  });
  let spawnError: Error | null = null;
  child.once('error', (err) => {
    spawnError = err;
  });
  if (o.detached) child.unref();
  // A first start on a new profile can take well over ten seconds on a slow Windows machine.
  const deadline = Date.now() + (o.readyMs ?? 30_000);
  while (Date.now() < deadline) {
    if (spawnError) throw new HostError('NEED_SETUP', `could not start Chrome: ${(spawnError as Error).message}`, EXIT.CONFIG);
    const endpoint = await liveEndpoint(o.userDataDir, o.fetch);
    if (endpoint) {
      // From here on Chrome's output is not needed; dropping the pipe must not stall it.
      child.stderr?.resume();
      return { endpoint, child };
    }
    if (exited) break;
    await new Promise((r) => setTimeout(r, o.pollMs ?? 100));
  }
  const exitedByItself = exited !== null;
  if (!exited) child.kill();
  // Exit 0 at once: another Chrome already runs on this profile and took the request over.
  if (exitedByItself && exitCode === 0) throw chromeNotAnswering(posix.basename(o.userDataDir.replaceAll('\\', '/')));
  const tail = stderr.trim().split('\n').slice(-3).join(' | ');
  throw new HostError(
    'NEED_SETUP',
    `Chrome did not open its debugging port${exited ? ` (${exited})` : ' within the time allowed'}${tail ? `: ${tail}` : ''}`,
    EXIT.CONFIG,
    'Close any other Chrome window using this agent profile, then try again',
  );
}

/** The parts of a Playwright browser the host uses; lets tests run without Chrome. */
export interface CdpBrowser {
  close(): Promise<void>;
  newBrowserCDPSession(): Promise<{ send(method: 'Browser.close'): Promise<unknown> }>;
}

export interface ChromeSession<B extends CdpBrowser> {
  browser: B;
  /** Started (or left behind) by a command: closed when the command ends. */
  owned: boolean;
  /** Closes Chrome when owned, otherwise only lets go of the connection; then releases the profile lock. */
  end(): Promise<void>;
}

export interface OpenSessionOptions<B extends CdpBrowser> {
  browsersDir: string;
  profile: string;
  chromePath: string | null;
  connect: (endpoint: string) => Promise<B>;
  spawn?: SpawnChrome;
  fetch?: FetchFn;
  alive?: (pid: number) => boolean;
  /** Chrome's own profile lock; options for tests. */
  holds?: HoldsOptions;
  readyMs?: number;
  /** How long an owned Chrome gets to exit after `Browser.close` before it is killed. */
  closeGraceMs?: number;
  onSpawn?: (child: ChildProcess) => void;
  /** Opens a tab on a running Chrome; a Chrome left without a window gets one before the attach. */
  openTab?: (endpoint: string, url: string) => Promise<void>;
}

/**
 * Locks the profile, then attaches to the Chrome already open on it or starts one. Fails with NEED_SETUP
 * (exit 78) when Chrome is missing or will not start, BUSY when another command holds the profile or a
 * Chrome holds it without answering.
 */
export async function openSession<B extends CdpBrowser>(o: OpenSessionOptions<B>): Promise<ChromeSession<B>> {
  const userDataDir = profileDir(o.browsersDir, o.profile);
  const marker = ownerMarker(o.browsersDir, o.profile);
  const release = lockProfile(o.browsersDir, o.profile, { alive: o.alive });
  let child: ChildProcess | null = null;
  let started = false;
  try {
    let endpoint = await findEndpoint(userDataDir, o.profile, { fetch: o.fetch, holds: o.holds, waitMs: o.readyMs });
    // A marker without a live Chrome is what a command that died left behind.
    const owned = endpoint ? existsSync(marker) : true;
    if (endpoint && !(await hasWindow(endpoint, o.fetch))) await (o.openTab ?? openTabOverHttp)(endpoint, 'about:blank').catch(() => {});
    if (!endpoint) {
      if (!o.chromePath) throw chromeMissing();
      // Written before the spawn: if this run dies while Chrome starts, the next run closes that Chrome.
      writeFileSync(marker, '', { mode: 0o600 });
      started = true;
      const s = await startChrome({
        chromePath: o.chromePath,
        userDataDir,
        spawn: o.spawn,
        fetch: o.fetch,
        readyMs: o.readyMs,
        onSpawn: (c) => {
          child = c;
          o.onSpawn?.(c);
        },
      });
      endpoint = s.endpoint;
    }
    const browser = await o.connect(endpoint).catch((err: unknown) => {
      throw new HostError('NEED_SETUP', `could not attach to Chrome: ${err instanceof Error ? err.message : err}`, EXIT.CONFIG);
    });
    let ended = false;
    return {
      browser,
      owned,
      async end() {
        if (ended) return;
        ended = true;
        // `gomfeed profile open` during the run removes the marker: the window is the member's now.
        const close = owned && existsSync(marker);
        try {
          if (close) await closeOwned(browser, child, { graceMs: o.closeGraceMs ?? 5_000, gone: () => !chromeHoldsProfile(userDataDir, o.holds) });
          else await withTimeout(browser.close(), CDP_CALL_MS).catch(() => {});
        } finally {
          if (close) rmSync(marker, { force: true });
          release();
        }
      },
    };
  } catch (err) {
    const c = child as ChildProcess | null;
    if (c && c.exitCode === null) c.kill();
    if (started) rmSync(marker, { force: true });
    release();
    throw err;
  }
}

/** How long one call to Chrome may take while closing; a wedged Chrome must not hold the command past its time. */
const CDP_CALL_MS = 3_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([p, new Promise<T>((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms)))]).finally(() =>
    clearTimeout(timer),
  );
}

/**
 * Closes an owned Chrome with `Browser.close` and waits for it to go: for the child's exit when this run
 * started it (killed after the grace), else until it lets go of the profile, so the next run never finds
 * it half closed.
 */
async function closeOwned(browser: CdpBrowser, child: ChildProcess | null, o: { graceMs: number; gone: () => boolean }): Promise<void> {
  const exitedPromise = child && child.exitCode === null && child.signalCode === null ? new Promise<void>((r) => child.once('exit', () => r())) : null;
  try {
    const cdp = await withTimeout(browser.newBrowserCDPSession(), CDP_CALL_MS);
    await withTimeout(cdp.send('Browser.close'), CDP_CALL_MS);
  } catch {
    // The connection may drop as Chrome goes away; the kill below covers a Chrome that stayed.
  }
  await withTimeout(browser.close(), CDP_CALL_MS).catch(() => {});
  if (!child) {
    const deadline = Date.now() + o.graceMs;
    while (!o.gone() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    return;
  }
  if (!exitedPromise) return;
  let timer: NodeJS.Timeout | undefined;
  const timedOut = await Promise.race([exitedPromise.then(() => false), new Promise<boolean>((r) => (timer = setTimeout(() => r(true), o.graceMs)))]);
  clearTimeout(timer);
  if (timedOut) child.kill('SIGKILL');
}

/**
 * `gomfeed profile open`: shows the profile's Chrome on `startUrl` and leaves it running. An open window is
 * reused, and either way it is the member's from now on, so no command will close it.
 */
export async function openProfileWindow(o: {
  browsersDir: string;
  profile: string;
  chromePath: string | null;
  startUrl: string;
  spawn?: SpawnChrome;
  fetch?: FetchFn;
  holds?: HoldsOptions;
  openTab?: (endpoint: string, url: string) => Promise<void>;
}): Promise<{ reused: boolean; userDataDir: string }> {
  const userDataDir = profileDir(o.browsersDir, o.profile);
  rmSync(ownerMarker(o.browsersDir, o.profile), { force: true });
  const endpoint = await findEndpoint(userDataDir, o.profile, { fetch: o.fetch, holds: o.holds });
  if (endpoint) {
    await (o.openTab ?? openTabOverHttp)(endpoint, o.startUrl).catch(() => {});
    return { reused: true, userDataDir };
  }
  if (!o.chromePath) throw chromeMissing();
  await startChrome({ chromePath: o.chromePath, userDataDir, startUrl: o.startUrl, detached: true, spawn: o.spawn, fetch: o.fetch });
  return { reused: false, userDataDir };
}

async function openTabOverHttp(endpoint: string, url: string): Promise<void> {
  await fetch(`${endpoint}/json/new?${encodeURI(url)}`, { method: 'PUT', signal: AbortSignal.timeout(3_000) });
}
