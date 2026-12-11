// `gomfeed doctor`: checks everything a job needs. It never starts Chrome; it reads the login state of a
// profile only from a window already open, and reads cookie names and domains, never their values.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { errorMessage } from './agent-error.ts';
import { loadConfig, loadDeviceSecret, type AgentConfig } from './config.ts';
import { createHubClient, isUnauthorized, type HubClient } from './hub-client.ts';
import { findChrome, hasWindow, liveEndpoint, profileDir, type FetchFn } from './browser/chrome.ts';
import { currentPlatform, releaseBaseUrl, releaseKeys, verifyTree } from './integrity.ts';
import type { AgentPaths } from './paths.ts';
import { readLauncherState, unackedRollback } from './self-update.ts';
import { isBelow } from './version.ts';

export type CheckStatus = 'ok' | 'warn' | 'fail';

/**
 * Every check name the doctor reports. The two profile checks carry the profile's name in the middle
 * (`profile <name>`, `profile <name> login`); they are listed here without it. The desktop app keeps
 * its own words for each one and tests against this list.
 */
export const DOCTOR_CHECKS = ['install', 'self-update', 'config', 'writes', 'credentials', 'hub', 'chrome', 'profile', 'profile login'] as const;

export interface Check {
  name: string;
  status: CheckStatus;
  detail: string;
}

/** A cookie's name and domain: all the doctor ever reads of one. */
export interface CookieName {
  name: string;
  domain: string;
}

export interface DoctorDeps {
  paths: AgentPaths;
  version: string;
  fetch?: typeof fetch;
  /** Default: Google Chrome found on this machine. */
  chromePath?: () => string | null;
  /** Default: `chrome --version`; null when it cannot tell. */
  chromeVersion?: (path: string) => string | null;
  /** Default: attaches to the open window over CDP and lists its cookies' names and domains. */
  windowCookies?: (endpoint: string) => Promise<CookieName[]>;
  /** Default: the keys pinned at build time. */
  releaseKeys?: readonly string[];
  /** Default: the release URL set at build time or in GOMFEED_RELEASE_URL. */
  releaseUrl?: () => string | null;
  platform?: string;
}

/** The cookie that shows a member is logged in to each network. */
const LOGIN_COOKIES = [
  ['Facebook', 'facebook.com', 'c_user'],
  ['Instagram', 'instagram.com', 'sessionid'],
  ['Threads', 'threads.com', 'sessionid'],
  ['X', 'x.com', 'auth_token'],
  ['Reddit', 'reddit.com', 'reddit_session'],
  ['TikTok', 'tiktok.com', 'sessionid'],
] as const;

const onDomain = (cookieDomain: string, site: string) => {
  const d = cookieDomain.replace(/^\./, '').toLowerCase();
  return d === site || d.endsWith(`.${site}`);
};

/** The networks a profile's cookies show it logged in to. */
export function loggedInNetworks(cookies: readonly CookieName[]): string[] {
  return LOGIN_COOKIES.filter(([, site, name]) => cookies.some((c) => c.name === name && onDomain(c.domain, site))).map(([label]) => label);
}

function defaultChromeVersion(path: string): string | null {
  // Chrome on Windows opens a window for --version instead of printing it.
  if (process.platform === 'win32') return null;
  try {
    return execFileSync(path, ['--version'], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Cookie names and domains of the open window, over a raw CDP socket: one `Storage.getCookies` on the
 * browser target, then the socket closes and the window stays as it was. Values are dropped unread.
 */
async function defaultWindowCookies(endpoint: string): Promise<CookieName[]> {
  const res = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(2_000) });
  const { webSocketDebuggerUrl: url } = (await res.json()) as { webSocketDebuggerUrl?: unknown };
  if (typeof url !== 'string') throw new Error('Chrome named no debugging socket');
  const ws = new WebSocket(url);
  try {
    return await new Promise<CookieName[]>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Chrome did not answer in time')), 5_000);
      ws.addEventListener('open', () => ws.send(JSON.stringify({ id: 1, method: 'Storage.getCookies' })));
      ws.addEventListener('error', () => reject(new Error('cannot reach the debugging socket')));
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data)) as { id?: number; result?: { cookies?: { name: string; domain: string }[] }; error?: { message: string } };
        if (msg.id !== 1) return;
        clearTimeout(timer);
        if (msg.error || !msg.result?.cookies) reject(new Error(msg.error?.message ?? 'no cookies in the answer'));
        else resolve(msg.result.cookies.map((c) => ({ name: c.name, domain: c.domain })));
      });
    });
  } finally {
    ws.close();
  }
}

/** The pid of a live command holding the profile, if any. */
function lockHolder(browsersDir: string, profile: string): number | null {
  let pid: number;
  try {
    pid = Number(readFileSync(`${profileDir(browsersDir, profile)}.lock`, 'utf8').trim());
  } catch {
    return null;
  }
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    return pid;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM' ? pid : null;
  }
}

export interface ProfileLogin {
  name: string;
  windowOpen: boolean;
  /** Null while unknown: the window is closed, or open but its cookies could not be read. */
  networks: string[] | null;
  /** Why an open window could not be read. */
  readError?: string;
}

/** A profile's login state from its open window only; a closed profile is never started. */
export async function profileLogin(deps: Pick<DoctorDeps, 'paths' | 'windowCookies'>, doFetch: typeof fetch, name: string): Promise<ProfileLogin> {
  const dir = profileDir(deps.paths.browsersDir, name);
  if (!existsSync(dir)) return { name, windowOpen: false, networks: null };
  const endpoint = await liveEndpoint(dir, doFetch as unknown as FetchFn);
  // A Chrome running with every window closed has no cookies to read; the next job opens a window in it.
  if (!endpoint || !(await hasWindow(endpoint, doFetch as unknown as FetchFn))) return { name, windowOpen: false, networks: null };
  try {
    return { name, windowOpen: true, networks: loggedInNetworks(await (deps.windowCookies ?? defaultWindowCookies)(endpoint)) };
  } catch (err) {
    return { name, windowOpen: true, networks: null, readError: errorMessage(err) };
  }
}

/** The light check behind `gomfeed profile status`: open windows' cookie names, no hub call, no Chrome start. */
export async function profileLogins(deps: Pick<DoctorDeps, 'paths' | 'windowCookies' | 'fetch'>, names: readonly string[]): Promise<ProfileLogin[]> {
  const doFetch = deps.fetch ?? fetch;
  return Promise.all(names.map((name) => profileLogin(deps, doFetch, name)));
}

function checkProfile(deps: DoctorDeps, login: ProfileLogin): Check[] {
  const { name } = login;
  const dir = profileDir(deps.paths.browsersDir, name);
  const open = `\`gomfeed profile open ${/\s/.test(name) ? `"${name}"` : name}\``;
  if (!existsSync(dir)) {
    return [{ name: `profile ${name}`, status: 'warn', detail: `no Chrome profile yet, so its jobs fail with NEED_LOGIN: run ${open} and log in` }];
  }
  const holder = lockHolder(deps.paths.browsersDir, name);
  const checks: Check[] = [{ name: `profile ${name}`, status: 'ok', detail: `${dir}${holder ? `; a job is using it now (pid ${holder})` : ''}` }];
  if (!login.windowOpen) {
    checks.push({ name: `profile ${name} login`, status: 'ok', detail: `unknown while its window is closed; run ${open} to check or log in` });
  } else if (login.readError !== undefined || login.networks === null) {
    checks.push({ name: `profile ${name} login`, status: 'warn', detail: `could not read the open window: ${login.readError ?? 'unknown error'}` });
  } else {
    checks.push(
      login.networks.length
        ? { name: `profile ${name} login`, status: 'ok', detail: `logged in to ${login.networks.join(', ')}` }
        : { name: `profile ${name} login`, status: 'warn', detail: `not logged in to any network yet; log in in the open window` },
    );
  }
  return checks;
}

/** Where this agent runs from, whether its files still match the signed manifest, and what self-update can do. */
function checkInstall(deps: DoctorDeps): Check[] {
  const { paths, version } = deps;
  if (!paths.packaged || !paths.versionDir) {
    return [{ name: 'install', status: 'ok', detail: `version ${version} running from source (${dirname(paths.commandsEntry)}); update it with git` }];
  }
  const keys = deps.releaseKeys ?? releaseKeys();
  const from = dirname(dirname(paths.versionDir)) === paths.installDir ? 'the install root' : 'the update area';
  const checks: Check[] = [];
  if (keys.length === 0) {
    checks.push({ name: 'install', status: 'fail', detail: `version ${version} from ${paths.versionDir}: this build pins no release public key, so it can neither verify itself nor update; install a signed build` });
  } else {
    try {
      const { files } = verifyTree(paths.versionDir, { version, platform: deps.platform ?? currentPlatform() }, keys);
      checks.push({ name: 'install', status: 'ok', detail: `version ${version} from ${from} (${paths.versionDir}), ${files} files match the signed manifest` });
    } catch (err) {
      checks.push({ name: 'install', status: 'fail', detail: `version ${version} from ${from} (${paths.versionDir}) does not match its signed manifest: ${(err as { code?: string }).code ?? 'ERROR'}: ${errorMessage(err)}; reinstall the agent` });
    }
  }

  const notes: string[] = [];
  let status: CheckStatus = 'ok';
  try {
    const url = (deps.releaseUrl ?? releaseBaseUrl)();
    if (keys.length === 0) {
      status = 'warn';
      notes.push('off (no pinned release key)');
    } else if (!url) {
      status = 'warn';
      notes.push('off (this build has no release URL)');
    } else notes.push(`from ${url} when the hub requires a newer version`);
  } catch (err) {
    status = 'fail';
    notes.push(`bad release URL: ${errorMessage(err)}`);
  }
  const state = readLauncherState(paths.updatesDir);
  if (state.bad.length) notes.push(`versions that failed here and are skipped: ${state.bad.join(', ')}`);
  const rollback = unackedRollback(paths.updatesDir);
  if (rollback) {
    if (status === 'ok') status = 'warn';
    notes.push(`rolled back from ${rollback.from} to ${rollback.to} at ${rollback.at} (${rollback.reason}); reported to the hub at the next poll`);
  }
  checks.push({ name: 'self-update', status, detail: notes.join('; ') });
  return checks;
}

/** `whoami` has no side effects, so this is safe while `gomfeed run` is polling. */
async function checkCredentials(client: HubClient, config: AgentConfig, version: string): Promise<Check> {
  try {
    const me = await client.whoami();
    if (me.agentId !== config.agentId || me.workspaceId !== config.workspaceId) {
      return { name: 'credentials', status: 'fail', detail: `the hub knows this secret as agent ${me.agentId} in workspace ${me.workspaceId}; run \`gomfeed login --force\`` };
    }
    if (isBelow(version, me.minVersion)) {
      return { name: 'credentials', status: 'warn', detail: `accepted, but version ${version} is below the hub minimum ${me.minVersion}: update the agent to get jobs` };
    }
    return { name: 'credentials', status: 'ok', detail: `accepted (hub minVersion ${me.minVersion})` };
  } catch (err) {
    if (isUnauthorized(err)) return { name: 'credentials', status: 'fail', detail: 'rejected: the agent was revoked or the secret is wrong; run `gomfeed login --force`' };
    return { name: 'credentials', status: 'fail', detail: errorMessage(err) };
  }
}

export interface DoctorReport {
  checks: Check[];
  profiles: ProfileLogin[];
}

export async function runDoctor(deps: DoctorDeps): Promise<Check[]> {
  return (await doctorReport(deps)).checks;
}

/** Every check, plus each profile's login state as `gomfeed doctor --json` prints it. */
export async function doctorReport(deps: DoctorDeps): Promise<DoctorReport> {
  const doFetch = deps.fetch ?? fetch;
  const { paths } = deps;
  const checks: Check[] = checkInstall(deps);

  let config: AgentConfig | null = null;
  try {
    config = loadConfig(paths.configFile);
    checks.push({ name: 'config', status: 'ok', detail: `agent ${config.agentId}, workspace ${config.workspaceId}, hub ${config.hubUrl}` });
    checks.push({
      name: 'writes',
      status: 'ok',
      detail: config.writes ? 'on: this machine posts comments the hub approved (`gomfeed writes off` to stop)' : 'off: comments are never posted from this machine (`gomfeed writes on` to allow)',
    });
  } catch (err) {
    checks.push({ name: 'config', status: 'fail', detail: `${errorMessage(err)}; run \`gomfeed login\`` });
  }

  let secret: string | null = null;
  try {
    secret = loadDeviceSecret(paths.credentialsFile);
  } catch (err) {
    checks.push({ name: 'credentials', status: 'fail', detail: errorMessage(err) });
  }

  if (config) {
    const hubUrl = config.hubUrl;
    try {
      await doFetch(hubUrl, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(5_000) });
      checks.push({ name: 'hub', status: 'ok', detail: `${hubUrl} reachable` });
      if (secret) {
        const agentId = config.agentId;
        const deviceSecret = secret;
        const client = createHubClient({ hubUrl, fetch: doFetch, timeoutMs: 10_000, credentials: () => ({ agentId, deviceSecret }) });
        checks.push(await checkCredentials(client, config, deps.version));
      }
    } catch (err) {
      checks.push({ name: 'hub', status: 'fail', detail: `${hubUrl} unreachable: ${errorMessage(err)}` });
    }
  }

  const chrome = (deps.chromePath ?? (() => findChrome({ platform: process.platform, env: process.env, home: homedir() })))();
  if (!chrome) {
    checks.push({ name: 'chrome', status: 'fail', detail: 'Google Chrome is not installed: install it from https://www.google.com/chrome/ (or set GOMFEED_CHROME_PATH)' });
  } else {
    const version = (deps.chromeVersion ?? defaultChromeVersion)(chrome);
    checks.push({ name: 'chrome', status: 'ok', detail: version ? `${version} (${chrome})` : chrome });
  }

  const profiles: ProfileLogin[] = [];
  if (config) {
    for (const name of config.profiles) {
      const login = await profileLogin(deps, doFetch, name);
      profiles.push(login);
      checks.push(...checkProfile(deps, login));
    }
  }
  return { checks, profiles };
}
