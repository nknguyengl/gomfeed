// `gomfeed login` and `gomfeed auth status|logout`: this machine's enrollment in a workspace.
import { rmSync } from 'node:fs';
import { AgentError, errorMessage } from '../agent-error.ts';
import { configExists, loadConfig, loadDeviceSecret, type AgentConfig } from '../config.ts';
import { enroll, parseProfileSpec } from '../enroll.ts';
import { createHubClient, HubError } from '../hub-client.ts';
import { defaultGomfeedUrl } from '../integrity.ts';
import type { AgentPaths } from '../paths.ts';
import { AGENT_VERSION } from '../version.ts';
import { lockHolder } from '../instance-lock.ts';
import type { AuthStatusJson } from '@gomfeed/contracts/agent';
import { args, quoteName, readSecret, USAGE } from './shared.ts';
import { browserLogin, type BrowserLoginDeps } from './browser-login.ts';
import { stopForLogout } from './daemon.ts';

/** The profile a login names when no `--profile` is given; the web's enroll command uses the same. */
export const DEFAULT_PROFILE = 'Default';

export const LOGIN_OPTIONS = {
  url: { type: 'string' },
  'web-url': { type: 'string' },
  profile: { type: 'string', multiple: true },
  token: { type: 'boolean' },
  force: { type: 'boolean' },
} as const;

export interface LoginRequest {
  url?: string;
  /** Where the browser approves this computer, when people open Gomfeed at another address than the agent's. */
  webUrl?: string;
  profiles?: string[];
  token?: boolean;
  force?: boolean;
}

export interface LoginDeps {
  paths: AgentPaths;
  readToken?: () => Promise<string>;
  fetch?: typeof fetch;
  browser?: BrowserLoginDeps;
}

function resolveUrl(url: string | undefined): string {
  const chosen = url?.trim() || defaultGomfeedUrl();
  if (!chosen) throw new AgentError('BAD_INPUT', 'no Gomfeed address is built into this agent', 'pass --url <the address you open Gomfeed at>');
  return chosen;
}

/** Logs this machine in and saves its config and credentials. */
export async function login(req: LoginRequest, deps: LoginDeps): Promise<AgentConfig> {
  const hubUrl = resolveUrl(req.url);
  const profiles = (req.profiles?.length ? req.profiles : [DEFAULT_PROFILE]).map(parseProfileSpec);
  if (configExists(deps.paths.configFile) && !req.force) {
    let who = 'an unreadable login';
    try {
      who = `agent ${loadConfig(deps.paths.configFile).agentId}`;
    } catch {
      // still a login to protect
    }
    throw new AgentError('BAD_INPUT', `this machine is already logged in as ${who}`, 'pass --force to log in again (the old agent stays on the hub until it is revoked in the web app)');
  }
  const token = req.token ? await (deps.readToken ?? (() => readSecret('enrollment token (enr_..., from the Agents page): ')))() : await tokenFromBrowser(hubUrl, req.webUrl?.trim() || hubUrl, deps);
  if (!token) throw new AgentError('BAD_INPUT', 'no token given');
  return enroll({ hubUrl, token, profiles, force: req.force }, { paths: deps.paths, version: AGENT_VERSION, fetch: deps.fetch });
}

function originOf(url: string, flag: string): string {
  try {
    return new URL(url).origin;
  } catch {
    throw new AgentError('BAD_INPUT', `invalid ${flag} "${url}"`);
  }
}

/**
 * The browser approves this computer at `webUrl`, where its sign-in lives; the one-time code and this run's
 * verifier buy an enrollment token from the hub at `url`.
 */
async function tokenFromBrowser(url: string, webUrl: string, deps: LoginDeps): Promise<string> {
  const origin = originOf(url, '--url');
  const { code, verifier } = await browserLogin(originOf(webUrl, '--web-url'), deps.browser);
  try {
    return (await createHubClient({ hubUrl: origin, fetch: deps.fetch }).cliExchange({ code, verifier })).token;
  } catch (err) {
    if (err instanceof HubError && err.status === 401) throw new AgentError('NEED_LOGIN', 'the sign-in code was refused (used, expired or not for this run)', 'run `gomfeed login` again');
    if (err instanceof HubError) throw new AgentError('UPSTREAM_BROKEN', `could not finish the sign-in: ${err.message}`);
    throw err;
  }
}

export async function cmdLogin(argv: string[], paths: AgentPaths): Promise<void> {
  const { values, positionals } = args(argv, LOGIN_OPTIONS);
  if (positionals.length) throw new AgentError('BAD_INPUT', `unexpected argument "${positionals[0]}"`, USAGE);
  const config = await login({ url: values.url, webUrl: values['web-url'], profiles: values.profile, token: values.token, force: values.force }, { paths });
  printLoggedIn(config);
  if (lockHolder(paths.lockFile) !== null) console.log('the running agent still uses the previous login: run `gomfeed daemon restart`');
  else console.log(`next: \`gomfeed profile open ${quoteName(config.profiles[0]!)}\` and log in to the networks, then \`gomfeed daemon start\` (or run \`gomfeed setup\`)`);
}

export function printLoggedIn(config: AgentConfig): void {
  console.log(`logged in as agent ${config.agentId} in workspace ${config.workspaceId}`);
  console.log(`profiles: ${config.profiles.join(', ')}`);
}

export async function cmdAuth(argv: string[], paths: AgentPaths): Promise<void> {
  const { values, positionals } = args(argv, { json: { type: 'boolean' } });
  const [action] = positionals;
  if ((action !== 'status' && action !== 'logout') || positionals.length !== 1 || (action === 'logout' && values.json)) {
    throw new AgentError('BAD_INPUT', 'expected: auth status [--json] | auth logout', USAGE);
  }
  if (action === 'status') {
    if (!configExists(paths.configFile)) {
      if (values.json) console.log(JSON.stringify({ loggedIn: false } satisfies AuthStatusJson));
      else console.log('not logged in: run `gomfeed login`');
      return;
    }
    const config = loadConfig(paths.configFile);
    let credentialsError: string | null = null;
    try {
      loadDeviceSecret(paths.credentialsFile);
    } catch (err) {
      credentialsError = errorMessage(err);
    }
    if (values.json) {
      console.log(
        JSON.stringify({ loggedIn: true, agentId: config.agentId, workspaceId: config.workspaceId, url: config.hubUrl, profiles: config.profiles, credentialsError } satisfies AuthStatusJson),
      );
      return;
    }
    const credentials = credentialsError === null ? 'readable' : `unusable (${credentialsError}); run \`gomfeed login --force\``;
    console.log(`agent        ${config.agentId}`);
    console.log(`workspace    ${config.workspaceId}`);
    console.log(`url          ${config.hubUrl}`);
    console.log(`profiles     ${config.profiles.join(', ')}`);
    console.log(`credentials  ${credentials}`);
    return;
  }
  if (!configExists(paths.configFile) && !configExists(paths.credentialsFile)) {
    console.log('not logged in');
    return;
  }
  let agentId: string | null = null;
  try {
    agentId = loadConfig(paths.configFile).agentId;
  } catch {
    // an unreadable config is removed all the same
  }
  // A service left behind would start at the next login, find no login and fail; remove it first.
  await stopForLogout(paths);
  rmSync(paths.configFile, { force: true });
  rmSync(paths.credentialsFile, { force: true });
  console.log(`logged out${agentId ? ` (agent ${agentId})` : ''}; the journal, logs and Chrome profiles are kept`);
  console.log('the agent stays listed in the workspace until it is revoked on the Agents page');
}
