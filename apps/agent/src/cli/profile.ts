// `gomfeed profile ...`: the agent's Chrome profiles: open one to log in, see the logins, add or take one away.
import { homedir } from 'node:os';
import { isErrorCode, type ProfileListJson, type ProfileLoginJson, type ProfileStatusJson } from '@gomfeed/contracts/agent';
import { AgentError, errorMessage } from '../agent-error.ts';
import { findChrome, openProfileWindow, profileDir, profileFolderProblem } from '../browser/chrome.ts';
import { HostError } from '../browser/host-error.ts';
import { loadConfig, saveConfig } from '../config.ts';
import { profileLogins, type ProfileLogin } from '../doctor.ts';
import { parseProfileSpec } from '../enroll.ts';
import type { AgentPaths } from '../paths.ts';
import { agentHub, hubCallError, readLogin } from './agent-hub.ts';
import { restartIfRunning } from './daemon.ts';
import { args, JSON_OPTION, printJson, quoteName, USAGE } from './shared.ts';

/** The networks a profile's jobs use, in the order `profile open` lists them. */
const LOGIN_PAGES = [
  ['Facebook', 'https://www.facebook.com/'],
  ['Instagram', 'https://www.instagram.com/'],
  ['Threads', 'https://www.threads.com/'],
  ['X', 'https://x.com/'],
  ['Reddit', 'https://www.reddit.com/'],
  ['TikTok', 'https://www.tiktok.com/'],
] as const;

/** The most profiles one agent may have; the hub refuses more. */
const MAX_PROFILES = 20;

const PROFILE_USAGE = 'expected: profile open <name> | profile status [<name>] [--json] | profile add|remove <name> [--json]';

export const loginJson = (p: ProfileLogin): ProfileLoginJson => ({ name: p.name, windowOpen: p.windowOpen, networks: p.networks });

const notOurs = (name: string, profiles: readonly string[]) => new AgentError('BAD_INPUT', `"${name}" is not one of this agent's profiles (${profiles.join(', ')})`);

/** `profile status [<name>] --json`: what the open windows show, cheap enough to poll every few seconds. */
async function cmdProfileStatus(name: string | undefined, json: boolean, paths: AgentPaths): Promise<void> {
  const config = loadConfig(paths.configFile);
  if (name !== undefined && !config.profiles.includes(name)) throw notOurs(name, config.profiles);
  const logins = await profileLogins({ paths }, name === undefined ? config.profiles : [name]);
  if (json) {
    printJson({ profiles: logins.map(loginJson) } satisfies ProfileStatusJson);
    return;
  }
  for (const p of logins) {
    const state = !p.windowOpen ? 'window closed (login unknown)' : p.networks === null ? `window open, unreadable${p.readError ? `: ${p.readError}` : ''}` : p.networks.length ? `logged in to ${p.networks.join(', ')}` : 'window open, logged in nowhere yet';
    console.log(`profile    ${p.name}: ${state}`);
  }
}

export async function openProfile(name: string, paths: AgentPaths): Promise<void> {
  const config = loadConfig(paths.configFile);
  if (!config.profiles.includes(name)) throw notOurs(name, config.profiles);
  let opened: Awaited<ReturnType<typeof openProfileWindow>>;
  try {
    opened = await openProfileWindow({
      browsersDir: paths.browsersDir,
      profile: name,
      chromePath: findChrome({ platform: process.platform, env: process.env, home: homedir() }),
      startUrl: LOGIN_PAGES[0][1],
    });
  } catch (err) {
    // The browser module's errors carry the shared codes (Chrome missing or not starting is NEED_SETUP).
    if (err instanceof HostError) {
      const own = err.code.replace(/^SC_/, '');
      throw new AgentError(isErrorCode(own) ? own : 'NEED_SETUP', err.message, err.hint);
    }
    throw err;
  }
  console.log(`${opened.reused ? 'the Chrome window of' : 'opened a Chrome window for'} profile ${name} (${opened.userDataDir})`);
  console.log('log in there to each network this profile collects from, then leave the window open or close it:');
  for (const [label, url] of LOGIN_PAGES) console.log(`  ${label.padEnd(10)} ${url}`);
  console.log('jobs use this window while it is open, and open their own (closed afterwards) when it is not');
}

export interface ProfileChangeDeps {
  paths: AgentPaths;
  fetch?: typeof fetch;
  /** Restarts a running service so the agent reads the new list; the real one by default. */
  restart?: (say: (line: string) => void) => Promise<void>;
  say?: (line: string) => void;
}

/**
 * Sends the new list to the hub first and saves it here only once the hub took it, so a refusal changes
 * nothing. A config that failed to save after the hub took the list is fixed by running the command again.
 */
async function changeProfiles(next: string[], deps: ProfileChangeDeps): Promise<string[]> {
  const { config, deviceSecret } = readLogin(deps.paths);
  try {
    await agentHub({ ...config, deviceSecret }, { fetch: deps.fetch }).setProfiles(next);
  } catch (err) {
    throw hubCallError(err, "change this computer's profiles on the Gomfeed server");
  }
  saveConfig(deps.paths.configFile, { ...config, profiles: next });
  const say = deps.say ?? ((line: string) => console.log(line));
  try {
    await (deps.restart ?? ((s) => restartIfRunning(deps.paths, s)))(say);
  } catch (err) {
    // The change is made on both sides: a restart that failed is said, on stderr so `--json` stays one object.
    console.error(`the profiles changed, but the agent could not be restarted (${errorMessage(err)}): run \`gomfeed daemon restart\``);
  }
  return next;
}

export async function addProfile(raw: string, deps: ProfileChangeDeps): Promise<string[]> {
  const spec = parseProfileSpec(raw);
  if (spec.droppedId) throw new AgentError('BAD_INPUT', `give the profile's name only, without "=": "${spec.name}"`);
  const problem = profileFolderProblem(spec.name);
  if (problem) throw new AgentError('BAD_INPUT', problem);
  const { profiles } = loadConfig(deps.paths.configFile);
  // Case is ignored: on macOS and Windows `Work` and `work` would share one Chrome profile folder.
  const same = profiles.find((p) => p.toLowerCase() === spec.name.toLowerCase());
  if (same) throw new AgentError('BAD_INPUT', `"${same}" is already one of this agent's profiles`);
  if (profiles.length >= MAX_PROFILES) throw new AgentError('BAD_INPUT', `at most ${MAX_PROFILES} profiles`, 'remove one first');
  return changeProfiles([...profiles, spec.name], deps);
}

export async function removeProfile(name: string, deps: ProfileChangeDeps): Promise<string[]> {
  const { profiles } = loadConfig(deps.paths.configFile);
  if (!profiles.includes(name)) throw notOurs(name, profiles);
  if (profiles.length === 1) throw new AgentError('BAD_INPUT', `"${name}" is this agent's only profile`, 'add another profile first, or log out');
  return changeProfiles(
    profiles.filter((p) => p !== name),
    deps,
  );
}

export async function cmdProfile(argv: string[], paths: AgentPaths): Promise<void> {
  const { values, positionals } = args(argv, JSON_OPTION);
  const [sub, name] = positionals;
  const json = values.json === true;
  if (sub === 'status' && positionals.length <= 2) return cmdProfileStatus(name, json, paths);
  if (!name || positionals.length !== 2) throw new AgentError('BAD_INPUT', PROFILE_USAGE, USAGE);
  if (sub === 'open' && !json) return openProfile(name, paths);
  if (sub !== 'add' && sub !== 'remove') throw new AgentError('BAD_INPUT', PROFILE_USAGE, USAGE);
  // Under --json stdout carries one JSON object: the restart's progress lines stay out of it.
  const say = json ? () => undefined : (line: string) => console.log(line);
  const profiles = sub === 'add' ? await addProfile(name, { paths, say }) : await removeProfile(name, { paths, say });
  if (json) {
    printJson({ profiles } satisfies ProfileListJson);
    return;
  }
  if (sub === 'add') console.log(`added profile ${name}; open it with \`gomfeed profile open ${quoteName(name)}\` and log in to the networks`);
  else console.log(`removed profile ${name}; its Chrome folder is kept at ${profileDir(paths.browsersDir, name)}`);
  console.log(`profiles: ${profiles.join(', ')}`);
}
