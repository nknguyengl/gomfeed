// The calls this machine's agent makes about itself from the command line: who it is, its Chrome profiles, leaving.
import { AgentError } from '../agent-error.ts';
import { loadConfig, loadDeviceSecret, type AgentConfig } from '../config.ts';
import { createHubClient, HubError, type HubClient } from '../hub-client.ts';
import type { AgentPaths } from '../paths.ts';

export interface AgentLogin {
  config: AgentConfig;
  deviceSecret: string;
}

/** The saved login; NEED_SETUP when either file is missing or unreadable. */
export function readLogin(paths: AgentPaths): AgentLogin {
  return { config: loadConfig(paths.configFile), deviceSecret: loadDeviceSecret(paths.credentialsFile) };
}

export function agentHub(login: { hubUrl: string; agentId: string; deviceSecret: string }, opts: { timeoutMs?: number; fetch?: typeof fetch } = {}): HubClient {
  const { hubUrl, agentId, deviceSecret } = login;
  return createHubClient({ hubUrl, fetch: opts.fetch, timeoutMs: opts.timeoutMs, credentials: () => ({ agentId, deviceSecret }) });
}

/** A hub without the route answers 404: these calls are newer than the server. */
export const isOldHub = (err: unknown): boolean => err instanceof HubError && err.status === 404;

/** Turns a failed hub call into the CLI's error codes; anything else is thrown again as it is. */
export function hubCallError(err: unknown, what: string): AgentError {
  if (!(err instanceof HubError)) throw err;
  if (isOldHub(err)) return new AgentError('NEED_SETUP', 'the Gomfeed server is too old for this', 'update the Gomfeed server');
  if (err.status === 401) return new AgentError('NEED_LOGIN', 'the Gomfeed server no longer accepts this computer (it was revoked)', 'log in again with `gomfeed login --force`');
  if (err.status === 400) return new AgentError('BAD_INPUT', `could not ${what}: ${err.detail ?? err.message}`);
  return new AgentError('UPSTREAM_BROKEN', `could not ${what}: ${err.message}`, err.status === 0 ? 'check the internet connection and try again' : undefined);
}
