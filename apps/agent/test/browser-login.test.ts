import { afterEach, describe, expect, it } from 'vitest';
import { browserLogin, pkceChallenge, type BrowserLoginDeps } from '../src/cli/browser-login.ts';
import { login } from '../src/cli/login.ts';
import { loadConfig } from '../src/config.ts';
import { IDS, SECRET, TOKEN, err, ok, startFakeHub, tempDir, testPaths } from './helpers.ts';

const CODE = 'c'.repeat(43);
const WEB = 'https://gomfeed.test';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A browser that answers the approval page by calling the loopback with what `act` builds from the page's query. */
function browser(act: (page: URL) => string[]) {
  const seen: { page?: URL; answers: Promise<{ status: number; body: string }[]> } = { answers: Promise.resolve([]) };
  const deps: BrowserLoginDeps = {
    platform: 'darwin',
    hostname: '  mac-1  ',
    print: () => {},
    openUrl: (url) => {
      const page = new URL(url);
      seen.page = page;
      const port = page.searchParams.get('port');
      seen.answers = (async () => {
        const out = [];
        for (const query of act(page)) {
          const res = await fetch(`http://127.0.0.1:${port}${query}`);
          out.push({ status: res.status, body: await res.text() });
        }
        return out;
      })();
    },
  };
  return { deps, seen };
}

const callback = (page: URL, extra: string) => `/callback?state=${page.searchParams.get('state')}&${extra}`;

describe('browserLogin', () => {
  it('opens the approval page with a fresh challenge and returns the code the browser brings back', async () => {
    const { deps, seen } = browser((page) => [callback(page, `code=${CODE}`)]);
    const result = await browserLogin(`${WEB}/some/path`, deps);
    const page = seen.page!;
    expect(`${page.origin}${page.pathname}`).toBe(`${WEB}/cli/authorize`);
    expect(Number(page.searchParams.get('port'))).toBeGreaterThanOrEqual(1024);
    expect(page.searchParams.get('host')).toBe('mac-1');
    expect(page.searchParams.get('os')).toBe('darwin');
    expect(page.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(page.searchParams.get('challenge')).toBe(pkceChallenge(result.verifier));
    expect(result.code).toBe(CODE);
    const [answer] = await seen.answers;
    expect(answer!.status).toBe(200);
    expect(answer!.body).toContain('close this tab');
    // The same page serves the CLI and the desktop app, so it names no terminal.
    expect(answer!.body).not.toMatch(/terminal|gomfeed login/);
  });

  it('refuses a callback for another sign-in and keeps waiting for the right one', async () => {
    const { deps, seen } = browser((page) => ['/callback?state=other&code=' + CODE, '/elsewhere', callback(page, `code=${CODE}`)]);
    expect((await browserLogin(WEB, deps)).code).toBe(CODE);
    expect((await seen.answers).map((a) => a.status)).toEqual([400, 404, 200]);
  });

  it('ends when the member cancels, or brings back no usable code', async () => {
    const denied = browser((page) => [callback(page, 'error=denied')]);
    await expect(browserLogin(WEB, denied.deps)).rejects.toMatchObject({ code: 'NEED_LOGIN', message: expect.stringContaining('cancelled') });
    const broken = browser((page) => [callback(page, 'code=short')]);
    await expect(browserLogin(WEB, broken.deps)).rejects.toMatchObject({ code: 'UPSTREAM_BROKEN' });
  });

  it('gives up after the wait and closes the loopback', async () => {
    let port = '';
    const deps: BrowserLoginDeps = { platform: 'win32', print: () => {}, timeoutMs: 50, openUrl: (url) => (port = new URL(url).searchParams.get('port')!) };
    await expect(browserLogin(WEB, deps)).rejects.toMatchObject({ code: 'NEED_LOGIN', message: expect.stringContaining('5 minutes') });
    await expect(fetch(`http://127.0.0.1:${port}/callback`)).rejects.toThrow();
  });

  it('points Linux at --token', async () => {
    await expect(browserLogin(WEB, { platform: 'linux', print: () => {}, openUrl: () => {} })).rejects.toMatchObject({ code: 'NEED_SETUP', hint: expect.stringContaining('--token') });
  });
});

describe('login through the browser', () => {
  async function setup(exchange = ok({ token: TOKEN, expiresAt: '2030-01-01T00:00:00.000Z' })) {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const hub = await startFakeHub((req) => (req.path === '/cli-exchange' ? exchange : ok({ agentId: IDS.agent, workspaceId: IDS.workspace, deviceSecret: SECRET })));
    cleanups.push(() => hub.close());
    return { hub, paths: testPaths(dir) };
  }

  it('trades the code and verifier for a token, then enrolls with it', async () => {
    const { hub, paths } = await setup();
    const { deps } = browser((page) => [callback(page, `code=${CODE}`)]);
    const config = await login({ url: hub.url, profiles: ['Work 1'] }, { paths, browser: deps });
    expect(config).toMatchObject({ agentId: IDS.agent, workspaceId: IDS.workspace, profiles: ['Work 1'] });
    expect(loadConfig(paths.configFile).agentId).toBe(IDS.agent);
    const [exchanged, enrolled] = hub.requests;
    expect(exchanged).toMatchObject({ method: 'POST', path: '/cli-exchange', auth: undefined, body: { code: CODE } });
    expect((exchanged!.body as { verifier: string }).verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(enrolled).toMatchObject({ path: '/enroll', body: { token: TOKEN, profiles: ['Work 1'] } });
  });

  it('approves at the address people open while trading the code with the hub the agent uses', async () => {
    const { hub, paths } = await setup();
    const { deps, seen } = browser((page) => [callback(page, `code=${CODE}`)]);
    await login({ url: hub.url, webUrl: `${WEB}/some/page` }, { paths, browser: deps });
    expect(seen.page!.origin).toBe(WEB);
    expect(hub.requests.map((r) => r.path)).toEqual(['/cli-exchange', '/enroll']);
    expect(loadConfig(paths.configFile).hubUrl).toBe(hub.url);
  });

  it('refuses a web address that is not one', async () => {
    const { hub, paths } = await setup();
    await expect(login({ url: hub.url, webUrl: 'not a url' }, { paths })).rejects.toMatchObject({ code: 'BAD_INPUT', message: expect.stringContaining('--web-url') });
    expect(hub.requests).toEqual([]);
  });

  it('says to run login again when the hub refuses the code', async () => {
    const { hub, paths } = await setup(err(401, 'NEED_LOGIN', 'used'));
    const { deps } = browser((page) => [callback(page, `code=${CODE}`)]);
    await expect(login({ url: hub.url }, { paths, browser: deps })).rejects.toMatchObject({ code: 'NEED_LOGIN', hint: expect.stringContaining('gomfeed login') });
    expect(hub.requests.map((r) => r.path)).toEqual(['/cli-exchange']);
  });
});
