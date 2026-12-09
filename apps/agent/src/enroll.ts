// `gomfeed login`: trades a one-time enrollment token for a device secret, then writes config and
// credentials (0600). The token and the secret are never printed.
import { hostname as osHostname } from 'node:os';
import { AgentOs, EnrollmentToken, ProfileName, type EnrollResponse } from '@gomfeed/contracts/agent';
import { AgentError } from './agent-error.ts';
import { profileFolderProblem } from './browser/chrome.ts';
import { HubUrl, configExists, loadConfig, saveConfig, saveDeviceSecret, type AgentConfig } from './config.ts';
import { createHubClient } from './hub-client.ts';
import type { AgentPaths } from './paths.ts';

export interface ProfileSpec {
  name: string;
  /** Given in the older `Name=<id>` form, which linked a Chrome profile through an extension: the id is ignored now. */
  droppedId: boolean;
}

/** `Name`. The older `Name=<id>` form is still accepted for a while; its id is dropped. */
export function parseProfileSpec(raw: string): ProfileSpec {
  const eq = raw.lastIndexOf('=');
  const name = (eq === -1 ? raw : raw.slice(0, eq)).trim();
  if (!ProfileName.safeParse(name).success) {
    throw new AgentError('BAD_INPUT', `invalid profile name "${name}": letters, digits, space, _ . - (max 64, starting with a letter or digit)`);
  }
  return { name, droppedId: eq !== -1 };
}

export interface EnrollOptions {
  hubUrl: string;
  token: string;
  profiles: ProfileSpec[];
  /** Replace an existing enrollment of this machine. */
  force?: boolean;
}

export interface EnrollDeps {
  paths: AgentPaths;
  version: string;
  fetch?: typeof fetch;
  hostname?: string;
  platform?: NodeJS.Platform;
}

export async function enroll(opts: EnrollOptions, deps: EnrollDeps): Promise<AgentConfig> {
  const hub = HubUrl.safeParse(opts.hubUrl);
  if (!hub.success) throw new AgentError('BAD_INPUT', `invalid --hub: ${hub.error.issues.map((i) => i.message).join('; ')}`);
  // Do not echo the value: it is a credential.
  if (!EnrollmentToken.safeParse(opts.token).success) throw new AgentError('BAD_INPUT', 'invalid --token: expected enr_ followed by 32-64 characters');
  if (opts.profiles.length === 0) throw new AgentError('BAD_INPUT', 'at least one --profile is required');
  const names = opts.profiles.map((p) => p.name);
  // Case is ignored: on macOS and Windows `Work` and `work` would share one Chrome profile folder.
  if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) throw new AgentError('BAD_INPUT', 'each --profile may be given only once (case is ignored)');
  for (const n of names) {
    const problem = profileFolderProblem(n);
    if (problem) throw new AgentError('BAD_INPUT', problem);
  }
  if (names.length > 20) throw new AgentError('BAD_INPUT', 'at most 20 profiles');
  const os = AgentOs.safeParse(deps.platform ?? process.platform);
  if (!os.success) throw new AgentError('NEED_SETUP', `unsupported OS ${deps.platform ?? process.platform}`);

  if (configExists(deps.paths.configFile) && !opts.force) {
    let current = 'unknown agent';
    try {
      current = `agent ${loadConfig(deps.paths.configFile).agentId}`;
    } catch {
      // An unreadable config still counts as an enrollment to protect.
    }
    throw new AgentError('BAD_INPUT', `this machine is already enrolled as ${current}`, 'pass --force to replace it (the old agent stays on the hub until an admin revokes it)');
  }

  const client = createHubClient({ hubUrl: hub.data, fetch: deps.fetch });
  const res: EnrollResponse = await client.enroll({
    token: opts.token,
    hostname: (deps.hostname ?? osHostname()).trim().slice(0, 100) || 'unknown',
    os: os.data,
    version: deps.version,
    profiles: names,
  });

  // A new enrollment always starts with posting off; the owner turns it on with `gomfeed writes on`.
  const config: AgentConfig = { hubUrl: hub.data, agentId: res.agentId, workspaceId: res.workspaceId, profiles: names, writes: false };
  saveDeviceSecret(deps.paths.credentialsFile, res.deviceSecret);
  saveConfig(deps.paths.configFile, config);
  return config;
}
