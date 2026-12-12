import { afterEach, describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ACTIVE_PORT_FILE,
  LOCK_MAX_AGE_MS,
  chromeArgs,
  chromeHoldsProfile,
  findChrome,
  liveEndpoint,
  lockProfile,
  openProfileWindow,
  openSession,
  ownerMarker,
  profileDir,
  profileFolderProblem,
  readActivePort,
  startChrome,
  type CdpBrowser,
  type FetchFn,
  type SpawnChrome,
} from '../src/browser/chrome.ts';
import { HostError } from '../src/browser/host-error.ts';
import { tempDir } from './helpers.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});
const dir = () => {
  const t = tempDir();
  cleanups.push(t.cleanup);
  return t.dir;
};

const WS_PATH = '/devtools/browser/0b0b0b0b-1111-4222-8333-444444444444';
const writePort = (userDataDir: string, port = 41_234, path = WS_PATH) => {
  mkdirSync(userDataDir, { recursive: true });
  writeFileSync(join(userDataDir, ACTIVE_PORT_FILE), `${port}\n${path}`);
};

/** Answers /json/version for whatever port file is on disk, as a running Chrome would. */
const fakeFetch = (live: () => boolean, path = WS_PATH): FetchFn => async (url) => {
  if (!live()) throw new Error('ECONNREFUSED');
  const port = new URL(url).port;
  return { ok: true, json: async () => ({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}${path}` }) };
};

interface FakeChild extends EventEmitter {
  pid: number;
  exitCode: number | null;
  signalCode: string | null;
  killed: string[];
  kill(sig?: string): boolean;
  unref(): void;
  stderr: EventEmitter & { setEncoding(): FakeChild['stderr']; resume(): void };
}

function fakeChild(): FakeChild {
  const stderr = Object.assign(new EventEmitter(), {
    setEncoding: () => stderr,
    resume: () => {},
  });
  const child = Object.assign(new EventEmitter(), {
    pid: 4242,
    exitCode: null as number | null,
    signalCode: null as string | null,
    killed: [] as string[],
    stderr,
    unref: () => {},
    kill(sig = 'SIGTERM') {
      child.killed.push(sig);
      child.exitCode = 0;
      child.emit('exit', 0, null);
      return true;
    },
  });
  return child;
}

/** A spawn that "starts Chrome": it records the call and writes the port file, like Chrome does. */
function fakeSpawn(opts: { writes?: boolean; exitEarly?: string } = {}) {
  const calls: { file: string; args: string[]; detached: boolean }[] = [];
  let child: FakeChild | null = null;
  let running = false;
  const spawn: SpawnChrome = (file, args, { detached }) => {
    calls.push({ file, args, detached });
    child = fakeChild();
    const userDataDir = args.find((a) => a.startsWith('--user-data-dir='))!.slice('--user-data-dir='.length);
    if (opts.exitEarly) {
      const c = child;
      setTimeout(() => {
        c.stderr.emit('data', opts.exitEarly);
        c.exitCode = 21;
        c.emit('exit', 21, null);
      }, 5);
    } else if (opts.writes !== false) {
      setTimeout(() => {
        writePort(userDataDir);
        running = true;
      }, 5);
    }
    return child as unknown as ChildProcess;
  };
  return { spawn, calls, child: () => child, running: () => running };
}

function fakeBrowser() {
  const calls: string[] = [];
  const browser: CdpBrowser = {
    close: async () => {
      calls.push('disconnect');
    },
    newBrowserCDPSession: async () => ({
      send: async (method: string) => {
        calls.push(method);
      },
    }),
  };
  return { browser, calls };
}

describe('findChrome', () => {
  const only = (path: string) => (p: string) => p === path;

  it('finds Chrome in /Applications, then ~/Applications on macOS', () => {
    const sys = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const user = '/Users/me/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    expect(findChrome({ platform: 'darwin', env: {}, home: '/Users/me', exists: only(sys) })).toBe(sys);
    expect(findChrome({ platform: 'darwin', env: {}, home: '/Users/me', exists: only(user) })).toBe(user);
  });

  it('looks in Program Files, Program Files (x86) and the per-user install on Windows', () => {
    const env = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };
    for (const root of Object.values(env)) {
      const exe = `${root}\\Google\\Chrome\\Application\\chrome.exe`;
      expect(findChrome({ platform: 'win32', env, home: 'C:\\Users\\me', exists: only(exe) })).toBe(exe);
    }
  });

  it('honours GOMFEED_CHROME_PATH and returns null when nothing is installed', () => {
    expect(findChrome({ platform: 'darwin', env: { GOMFEED_CHROME_PATH: '/opt/chrome' }, home: '/h', exists: only('/opt/chrome') })).toBe('/opt/chrome');
    expect(findChrome({ platform: 'darwin', env: { GOMFEED_CHROME_PATH: '/opt/missing' }, home: '/h', exists: () => false })).toBeNull();
    expect(findChrome({ platform: 'win32', env: {}, home: 'C:\\Users\\me', exists: () => false })).toBeNull();
  });
});

describe('chromeArgs and profileDir', () => {
  it('opens the debugging port on loopback, lets Chrome pick it, and never flags automation (navigator.webdriver stays false)', () => {
    const args = chromeArgs('/data/browsers/Work 1');
    expect(args).toContain('--user-data-dir=/data/browsers/Work 1');
    expect(args).toContain('--remote-debugging-port=0');
    expect(args).toContain('--remote-debugging-address=127.0.0.1');
    expect(args.some((a) => a.includes('enable-automation') || a.includes('headless'))).toBe(false);
    expect(args).toContain('--disable-blink-features=AutomationControlled');
    expect(args.at(-1)).toBe('about:blank');
  });

  it('refuses profile names Windows cannot use as a folder', () => {
    for (const bad of ['CON', 'nul', 'Com1', 'LPT9.work', 'Work.', 'Work ']) expect(profileFolderProblem(bad)).toMatch(/cannot be a folder name on Windows/);
    for (const ok of ['Default', 'Work 1', 'console', 'a.b']) expect(profileFolderProblem(ok)).toBeNull();
    expect(() => profileDir('/b', 'CON')).toThrow(HostError);
  });

  it('keeps each profile in its own directory and refuses names that could leave it', () => {
    expect(profileDir('/data/browsers', 'Work 1', 'darwin')).toBe('/data/browsers/Work 1');
    expect(profileDir('C:\\data\\browsers', 'Work 1', 'win32')).toBe('C:\\data\\browsers\\Work 1');
    for (const bad of ['../etc', '.hidden', 'a/b', '']) expect(() => profileDir('/data/browsers', bad, 'darwin')).toThrow(HostError);
  });
});

describe('DevToolsActivePort', () => {
  it('reads the port and browser path, and ignores a malformed file', () => {
    const d = dir();
    writePort(d, 9555);
    expect(readActivePort(d)).toEqual({ port: 9555, path: WS_PATH });
    writeFileSync(join(d, ACTIVE_PORT_FILE), 'garbage');
    expect(readActivePort(d)).toBeNull();
  });

  it('counts the endpoint as live only when the same browser answers on the port', async () => {
    const d = dir();
    expect(await liveEndpoint(d, fakeFetch(() => true))).toBeNull();
    writePort(d, 9555);
    expect(await liveEndpoint(d, fakeFetch(() => true))).toBe('http://127.0.0.1:9555');
    expect(await liveEndpoint(d, fakeFetch(() => false))).toBeNull();
    expect(await liveEndpoint(d, fakeFetch(() => true, '/devtools/browser/other'))).toBeNull();
  });
});

describe('lockProfile', () => {
  it('lets one run hold a profile, refuses a second with BUSY, and is free again on release', () => {
    const d = dir();
    const release = lockProfile(d, 'Work 1', { alive: () => true });
    const err = (() => {
      try {
        lockProfile(d, 'Work 1', { alive: () => true });
      } catch (e) {
        return e as HostError;
      }
      throw new Error('expected BUSY');
    })();
    expect(err.code).toBe('SC_BUSY');
    expect(err.exitCode).toBe(75);
    release();
    expect(existsSync(join(d, 'Work 1.lock'))).toBe(false);
    lockProfile(d, 'Work 1', { alive: () => true })();
  });

  it('takes over a lock left by a run that is gone', () => {
    const d = dir();
    writeFileSync(join(d, 'Work 1.lock'), '999999 100');
    const release = lockProfile(d, 'Work 1', { alive: () => false, boot: 100 });
    expect(readFileSync(join(d, 'Work 1.lock'), 'utf8')).toBe(`${process.pid} 100`);
    release();
  });

  it('takes over a lock written before a reboot or older than any run, even when its pid is alive again', () => {
    const d = dir();
    const file = join(d, 'Work 1.lock');
    writeFileSync(file, '4242 100');
    lockProfile(d, 'Work 1', { alive: () => true, boot: 5_000 })();
    writeFileSync(file, '4242 100');
    const old = (Date.now() - LOCK_MAX_AGE_MS - 60_000) / 1000;
    utimesSync(file, old, old);
    lockProfile(d, 'Work 1', { alive: () => true, boot: 100 })();
    writeFileSync(file, '4242 100');
    expect(() => lockProfile(d, 'Work 1', { alive: () => true, boot: 101 })).toThrow(/in use by another command \(pid 4242\)/);
  });
});

describe('chromeHoldsProfile', () => {
  it.skipIf(process.platform === 'win32')("reads Chrome's SingletonLock: held while its pid on this machine is alive", () => {
    const d = dir();
    expect(chromeHoldsProfile(d)).toBe(false);
    symlinkSync('mac-1-4242', join(d, 'SingletonLock'));
    expect(chromeHoldsProfile(d, { host: 'mac-1', alive: (pid) => pid === 4242 })).toBe(true);
    expect(chromeHoldsProfile(d, { host: 'mac-1', alive: () => false })).toBe(false);
    expect(chromeHoldsProfile(d, { host: 'other-mac', alive: () => true })).toBe(false);
  });
});

describe('startChrome', () => {
  it('fails with NEED_SETUP and Chrome\'s own words when Chrome exits before opening its port', async () => {
    const d = dir();
    const s = fakeSpawn({ exitEarly: 'profile in use by another process\n' });
    const err = await startChrome({ chromePath: '/c', userDataDir: join(d, 'p'), spawn: s.spawn, fetch: fakeFetch(() => false), pollMs: 2 }).catch((e: HostError) => e);
    expect(err).toBeInstanceOf(HostError);
    expect((err as HostError).code).toBe('SC_NEED_SETUP');
    expect((err as HostError).exitCode).toBe(78);
    expect((err as HostError).message).toMatch(/exited with 21.*profile in use/);
  });

  it('reports BUSY when Chrome exits 0 at once, having handed the profile to a Chrome already running', async () => {
    const d = dir();
    const s = fakeSpawn({ writes: false });
    const spawn: SpawnChrome = (file, args, o) => {
      const c = s.spawn(file, args, o) as unknown as FakeChild;
      setTimeout(() => {
        c.exitCode = 0;
        c.emit('exit', 0, null);
      }, 5);
      return c as unknown as ChildProcess;
    };
    const err = await startChrome({ chromePath: '/c', userDataDir: join(d, 'Work 1'), spawn, fetch: fakeFetch(() => false), pollMs: 2 }).catch((e: HostError) => e);
    expect((err as HostError).code).toBe('SC_BUSY');
    expect((err as HostError).exitCode).toBe(75);
  });

  it('gives up after the ready time and stops the Chrome it started', async () => {
    const d = dir();
    const s = fakeSpawn({ writes: false });
    const err = await startChrome({ chromePath: '/c', userDataDir: join(d, 'p'), spawn: s.spawn, fetch: fakeFetch(() => false), readyMs: 30, pollMs: 2 }).catch((e: HostError) => e);
    expect((err as HostError).code).toBe('SC_NEED_SETUP');
    expect(s.child()!.killed).toEqual(['SIGTERM']);
  });

  it('removes a port file left by an earlier Chrome before starting', async () => {
    const d = dir();
    const userDataDir = join(d, 'p');
    writePort(userDataDir, 1111, '/devtools/browser/stale');
    const s = fakeSpawn();
    const started = await startChrome({ chromePath: '/c', userDataDir, spawn: s.spawn, fetch: fakeFetch(s.running), pollMs: 2 });
    expect(started.endpoint).toBe('http://127.0.0.1:41234');
  });
});

describe('openSession', () => {
  it('starts Chrome when none is open, owns it, and closes it and frees the profile at the end', async () => {
    const d = dir();
    const s = fakeSpawn();
    const b = fakeBrowser();
    const endpoints: string[] = [];
    const session = await openSession({
      browsersDir: d,
      profile: 'Work 1',
      chromePath: '/chrome',
      spawn: s.spawn,
      fetch: fakeFetch(s.running),
      connect: async (e) => {
        endpoints.push(e);
        return b.browser;
      },
      closeGraceMs: 20,
    });
    expect(session.owned).toBe(true);
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]!.detached).toBe(false);
    expect(s.calls[0]!.args).toContain(`--user-data-dir=${join(d, 'Work 1')}`);
    expect(endpoints).toEqual(['http://127.0.0.1:41234']);
    expect(existsSync(ownerMarker(d, 'Work 1'))).toBe(true);
    expect(existsSync(join(d, 'Work 1.lock'))).toBe(true);
    await session.end();
    expect(b.calls).toEqual(['Browser.close', 'disconnect']);
    // Chrome did not exit on its own within the grace: it is killed.
    expect(s.child()!.killed).toEqual(['SIGKILL']);
    expect(existsSync(ownerMarker(d, 'Work 1'))).toBe(false);
    expect(existsSync(join(d, 'Work 1.lock'))).toBe(false);
  });

  it('attaches to a window the member opened and leaves it open', async () => {
    const d = dir();
    writePort(join(d, 'Work 1'));
    const s = fakeSpawn();
    const b = fakeBrowser();
    const session = await openSession({ browsersDir: d, profile: 'Work 1', chromePath: '/chrome', spawn: s.spawn, fetch: fakeFetch(() => true), connect: async () => b.browser });
    expect(session.owned).toBe(false);
    expect(s.calls).toHaveLength(0);
    await session.end();
    expect(b.calls).toEqual(['disconnect']);
    expect(existsSync(join(d, 'Work 1.lock'))).toBe(false);
  });

  it('opens a window in a member\'s Chrome left running with none, before attaching, and only then', async () => {
    const d = dir();
    writePort(join(d, 'Work 1'));
    let pages: string[] = [];
    const fetchList: FetchFn = async (url) => {
      if (url.endsWith('/json/list')) return { ok: true, json: async () => pages.map((type) => ({ type })) };
      return fakeFetch(() => true)(url, { signal: AbortSignal.timeout(1_000) });
    };
    const opened: string[] = [];
    const steps: string[] = [];
    const open = async () => {
      const b = fakeBrowser();
      const session = await openSession({
        browsersDir: d,
        profile: 'Work 1',
        chromePath: '/chrome',
        fetch: fetchList,
        openTab: async (endpoint, url) => {
          steps.push('openTab');
          opened.push(`${endpoint} ${url}`);
        },
        connect: async () => {
          steps.push('connect');
          return b.browser;
        },
      });
      await session.end();
    };
    pages = ['service_worker'];
    await open();
    expect(opened).toEqual(['http://127.0.0.1:41234 about:blank']);
    expect(steps).toEqual(['openTab', 'connect']);
    pages = ['page', 'service_worker'];
    await open();
    expect(opened).toHaveLength(1);
  });

  it('closes a Chrome that an earlier run started but never closed', async () => {
    const d = dir();
    writePort(join(d, 'Work 1'));
    writeFileSync(ownerMarker(d, 'Work 1'), '777');
    const b = fakeBrowser();
    const session = await openSession({ browsersDir: d, profile: 'Work 1', chromePath: '/chrome', fetch: fakeFetch(() => true), connect: async () => b.browser });
    expect(session.owned).toBe(true);
    await session.end();
    expect(b.calls).toEqual(['Browser.close', 'disconnect']);
    expect(existsSync(ownerMarker(d, 'Work 1'))).toBe(false);
  });

  const heldProfile = (d: string) => {
    const userDataDir = join(d, 'Work 1');
    mkdirSync(userDataDir, { recursive: true });
    symlinkSync('mac-1-4242', join(userDataDir, 'SingletonLock'));
    return { userDataDir, holds: { host: 'mac-1', alive: () => true } };
  };

  it.skipIf(process.platform === 'win32')('waits for a Chrome that holds the profile but is slow to answer, and never starts a second one', async () => {
    const d = dir();
    const { userDataDir, holds } = heldProfile(d);
    const s = fakeSpawn();
    let answering = false;
    setTimeout(() => {
      writePort(userDataDir);
      answering = true;
    }, 30);
    const b = fakeBrowser();
    const session = await openSession({ browsersDir: d, profile: 'Work 1', chromePath: '/chrome', spawn: s.spawn, fetch: fakeFetch(() => answering), holds, connect: async () => b.browser, readyMs: 2_000 });
    expect(s.calls).toHaveLength(0);
    expect(session.owned).toBe(false);
    await session.end();
    expect(b.calls).toEqual(['disconnect']);
  });

  it.skipIf(process.platform === 'win32')('reports BUSY, without starting Chrome, when a Chrome holds the profile and never answers', async () => {
    const d = dir();
    const { userDataDir, holds } = heldProfile(d);
    writePort(userDataDir);
    const s = fakeSpawn();
    const err = await openSession({ browsersDir: d, profile: 'Work 1', chromePath: '/chrome', spawn: s.spawn, fetch: fakeFetch(() => false), holds, connect: async () => fakeBrowser().browser, readyMs: 50 }).catch(
      (e: HostError) => e,
    );
    expect((err as HostError).code).toBe('SC_BUSY');
    expect((err as HostError).exitCode).toBe(75);
    expect(s.calls).toHaveLength(0);
    // The running Chrome's port file is left alone.
    expect(readActivePort(userDataDir)).not.toBeNull();
    expect(existsSync(join(d, 'Work 1.lock'))).toBe(false);
  });

  it("marks the Chrome as the run's before spawning it, and leaves it open once `gomfeed profile open` takes it over", async () => {
    const d = dir();
    const s = fakeSpawn();
    const b = fakeBrowser();
    let markedAtSpawn = false;
    const session = await openSession({
      browsersDir: d,
      profile: 'Work 1',
      chromePath: '/chrome',
      spawn: s.spawn,
      fetch: fakeFetch(s.running),
      connect: async () => b.browser,
      onSpawn: () => (markedAtSpawn = existsSync(ownerMarker(d, 'Work 1'))),
    });
    expect(markedAtSpawn).toBe(true);
    await openProfileWindow({ browsersDir: d, profile: 'Work 1', chromePath: '/chrome', startUrl: 'https://www.facebook.com/', fetch: fakeFetch(s.running), openTab: async () => {} });
    await session.end();
    expect(b.calls).toEqual(['disconnect']);
    expect(s.child()!.killed).toEqual([]);
    expect(existsSync(join(d, 'Work 1.lock'))).toBe(false);
  });

  it('reports a missing Chrome as NEED_SETUP and frees the profile', async () => {
    const d = dir();
    const err = await openSession({ browsersDir: d, profile: 'Work 1', chromePath: null, fetch: fakeFetch(() => false), connect: async () => fakeBrowser().browser }).catch((e: HostError) => e);
    expect((err as HostError).code).toBe('SC_NEED_SETUP');
    expect((err as HostError).exitCode).toBe(78);
    expect(existsSync(join(d, 'Work 1.lock'))).toBe(false);
  });

  it('stops the Chrome it started when attaching fails', async () => {
    const d = dir();
    const s = fakeSpawn();
    const err = await openSession({
      browsersDir: d,
      profile: 'Work 1',
      chromePath: '/chrome',
      spawn: s.spawn,
      fetch: fakeFetch(s.running),
      connect: async () => {
        throw new Error('ws closed');
      },
    }).catch((e: HostError) => e);
    expect((err as HostError).code).toBe('SC_NEED_SETUP');
    expect(s.child()!.killed).toEqual(['SIGTERM']);
    expect(existsSync(ownerMarker(d, 'Work 1'))).toBe(false);
    expect(existsSync(join(d, 'Work 1.lock'))).toBe(false);
  });
});

describe('openProfileWindow', () => {
  it('starts a detached Chrome on the page to log in to and leaves no job marker', async () => {
    const d = dir();
    const s = fakeSpawn();
    const res = await openProfileWindow({ browsersDir: d, profile: 'Work 1', chromePath: '/chrome', startUrl: 'https://www.facebook.com/', spawn: s.spawn, fetch: fakeFetch(s.running) });
    expect(res.reused).toBe(false);
    expect(s.calls[0]!.detached).toBe(true);
    expect(s.calls[0]!.args.at(-1)).toBe('https://www.facebook.com/');
    expect(existsSync(ownerMarker(d, 'Work 1'))).toBe(false);
  });

  it('reuses an open window and takes it over from a job, so no job closes it', async () => {
    const d = dir();
    writePort(join(d, 'Work 1'));
    writeFileSync(ownerMarker(d, 'Work 1'), '777');
    const s = fakeSpawn();
    const tabs: string[] = [];
    const res = await openProfileWindow({
      browsersDir: d,
      profile: 'Work 1',
      chromePath: '/chrome',
      startUrl: 'https://www.facebook.com/',
      spawn: s.spawn,
      fetch: fakeFetch(() => true),
      openTab: async (_e, url) => {
        tabs.push(url);
      },
    });
    expect(res.reused).toBe(true);
    expect(s.calls).toHaveLength(0);
    expect(tabs).toEqual(['https://www.facebook.com/']);
    expect(existsSync(ownerMarker(d, 'Work 1'))).toBe(false);
  });
});
