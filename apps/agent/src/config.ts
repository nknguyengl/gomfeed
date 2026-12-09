// config.json (what the agent is and which profiles it may use) and the credentials file (the device secret).
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AgentId, DeviceSecret, ProfileName, WorkspaceId } from '@gomfeed/contracts/agent';
import { AgentError, errorMessage } from './agent-error.ts';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The hub origin. https everywhere; plain http only on loopback, because the bearer carries the
 * device secret. A path is not allowed: the agent appends `/agent/v1/...` itself.
 */
export const HubUrl = z
  .string()
  .trim()
  .transform((s, ctx) => {
    let url: URL;
    try {
      url = new URL(s);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'not a URL' });
      return z.NEVER;
    }
    const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname));
    if (!secure) ctx.addIssue({ code: 'custom', message: 'hub URL must be https (http only for localhost)' });
    if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
      ctx.addIssue({ code: 'custom', message: 'hub URL must be an origin like https://hub.example.com' });
    }
    return url.origin;
  });

export const AgentConfig = z.strictObject({
  hubUrl: HubUrl,
  agentId: AgentId,
  workspaceId: WorkspaceId,
  /** Chrome profiles the member picked at enroll; a job naming any other profile is refused. */
  profiles: z.array(ProfileName).min(1).max(20),
  /**
   * Whether this machine posts the comments the hub approved (`gomfeed writes on|off`). Off by default, and
   * for a config written before the switch existed.
   */
  writes: z.boolean().default(false),
});
export type AgentConfig = z.infer<typeof AgentConfig>;

const Credentials = z.strictObject({ deviceSecret: DeviceSecret });

/** Writes through a temp file + rename so a crash never leaves a half-written file. */
export function writeFileAtomic(file: string, content: string, mode?: number): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, content, mode === undefined ? undefined : { mode });
    if (mode !== undefined) chmodSync(tmp, mode); // the umask may have narrowed or widened it
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

function readJson(file: string, what: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new AgentError('NEED_SETUP', `${what} not found at ${file}`, 'run `gomfeed login` first');
    throw new AgentError('NEED_SETUP', `cannot read ${what} at ${file}: ${errorMessage(err)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new AgentError('NEED_SETUP', `${what} at ${file} is not valid JSON`);
  }
}

export const configExists = (file: string): boolean => existsSync(file);

export function loadConfig(file: string): AgentConfig {
  const parsed = AgentConfig.safeParse(readJson(file, 'config'));
  if (!parsed.success) throw new AgentError('NEED_SETUP', `config at ${file} is invalid: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export function saveConfig(file: string, config: z.input<typeof AgentConfig>): void {
  writeFileAtomic(file, `${JSON.stringify(AgentConfig.parse(config), null, 2)}\n`);
}

/** Turns posting on or off in the saved config (atomic: the rest of the config is kept as it is). */
export function setWrites(file: string, writes: boolean): AgentConfig {
  const config = { ...loadConfig(file), writes };
  saveConfig(file, config);
  return config;
}

/** The secret is only ever returned to the caller; error messages never include it. */
export function loadDeviceSecret(file: string): string {
  const parsed = Credentials.safeParse(readJson(file, 'credentials'));
  if (!parsed.success) throw new AgentError('NEED_SETUP', `credentials at ${file} are invalid`, 'run `gomfeed login --force`');
  return parsed.data.deviceSecret;
}

/** Owner read/write only (0600); Windows ignores POSIX modes and relies on the per-user profile ACL. */
export function saveDeviceSecret(file: string, deviceSecret: string): void {
  writeFileAtomic(file, `${JSON.stringify(Credentials.parse({ deviceSecret }))}\n`, 0o600);
}
