// `gomfeed setup`: everything a new machine needs, in order: log in, log the profile in to the networks,
// check, start the daemon. Each step says what it did; a failing check stops before the daemon.
import { AgentError } from '../agent-error.ts';
import { configExists, loadConfig, type AgentConfig } from '../config.ts';
import type { Check } from '../doctor.ts';
import type { AgentPaths } from '../paths.ts';
import { LOGIN_OPTIONS, type LoginRequest } from './login.ts';
import { args, quoteName, USAGE } from './shared.ts';

export interface SetupSteps {
  login(req: LoginRequest): Promise<AgentConfig>;
  openProfile(name: string): Promise<void>;
  /** False when nobody can press Enter (stdin is not a terminal). */
  waitForEnter(prompt: string): Promise<boolean>;
  doctor(): Promise<Check[]>;
  startDaemon(): Promise<void>;
  say(line: string): void;
}

export async function runSetup(req: LoginRequest, paths: Pick<AgentPaths, 'configFile'>, steps: SetupSteps): Promise<number> {
  let config: AgentConfig;
  if (configExists(paths.configFile) && !req.force) {
    config = loadConfig(paths.configFile);
    steps.say(`1/4 login: already logged in as agent ${config.agentId} (pass --force to log in again)`);
  } else {
    steps.say('1/4 login');
    config = await steps.login(req);
  }
  const profile = config.profiles[0]!;
  steps.say(`2/4 Chrome profile ${profile}`);
  await steps.openProfile(profile);
  const waited = await steps.waitForEnter('log in to the networks in that Chrome window, then press Enter here ');
  if (!waited) steps.say(`not a terminal: not waiting; log in later with \`gomfeed profile open ${quoteName(profile)}\``);
  steps.say('3/4 checks');
  const checks = await steps.doctor();
  for (const c of checks) steps.say(`${c.status.toUpperCase().padEnd(4)} ${c.name}: ${c.detail}`);
  if (checks.some((c) => c.status === 'fail')) {
    steps.say('a check failed: fix it, then run `gomfeed setup` again (the daemon was not started)');
    return 1;
  }
  steps.say('4/4 daemon');
  await steps.startDaemon();
  steps.say('done: the agent runs in the background and starts again at login; see `gomfeed daemon status`');
  return 0;
}

export function parseSetup(argv: string[]): LoginRequest {
  const { values, positionals } = args(argv, LOGIN_OPTIONS);
  if (positionals.length) throw new AgentError('BAD_INPUT', `unexpected argument "${positionals[0]}"`, USAGE);
  return { url: values.url, webUrl: values['web-url'], profiles: values.profile, token: values.token, force: values.force };
}

