#!/usr/bin/env node
// `gomfeed` CLI entry. stdout = output and logs, stderr = `CODE: message`; exit 2 on an AgentError.
// The hidden `run` command is what the launcher starts (cli/run.ts).
import { existsSync } from 'node:fs';
import { AgentError, errorMessage } from './agent-error.ts';
import type { AgentStatusJson, DoctorJson } from '@gomfeed/contracts/agent';
import { profileDir } from './browser/chrome.ts';
import { daemonAction, cmdDaemon } from './cli/daemon.ts';
import { cmdAuth, cmdLogin, login, printLoggedIn } from './cli/login.ts';
import { cmdProfile, loginJson, openProfile } from './cli/profile.ts';
import { cmdRun } from './cli/run.ts';
import { parseSetup, runSetup } from './cli/setup.ts';
import { args, JSON_OPTION, printError, printJson, quoteName, USAGE, waitForEnter } from './cli/shared.ts';
import { cmdUpdate } from './cli/update.ts';
import { configExists, loadConfig, setWrites } from './config.ts';
import { doctorReport, runDoctor } from './doctor.ts';
import { lockHolder } from './instance-lock.ts';
import { openJournal } from './journal.ts';
import { resolvePaths, type AgentPaths } from './paths.ts';
import { daemonStatus, type Autostart } from './service-install.ts';
import { AGENT_VERSION } from './version.ts';

const WRITES_ON_WARNING = `posting is ON: this machine will post the comments the hub approves, as the accounts
logged in to the enrolled Chrome profiles. Turn it off any time with \`gomfeed writes off\`.`;

const writesLine = (on: boolean) => (on ? 'on (posts comments the hub approved)' : 'off (comments are never posted from this machine)');

function cmdWrites(argv: string[], paths: AgentPaths): void {
  const { positionals } = args(argv, {});
  const [action] = positionals;
  if ((action !== 'on' && action !== 'off' && action !== 'status') || positionals.length !== 1) throw new AgentError('BAD_INPUT', 'expected: writes on|off|status', USAGE);
  if (action === 'status') {
    console.log(`writes     ${writesLine(loadConfig(paths.configFile).writes)}`);
    return;
  }
  setWrites(paths.configFile, action === 'on');
  console.log(action === 'on' ? WRITES_ON_WARNING : 'posting is OFF: this machine will not post comments.');
  if (lockHolder(paths.lockFile) !== null) console.log('the running agent picks this up at its next poll; no restart needed');
}

/** `--json` and nothing else; anything more is a usage error. */
function jsonFlag(argv: string[], command: string): boolean {
  const { values, positionals } = args(argv, JSON_OPTION);
  if (positionals.length) throw new AgentError('BAD_INPUT', `\`${command}\` takes no arguments besides --json`, USAGE);
  return values.json === true;
}

function pendingResults(paths: AgentPaths): number {
  const journal = openJournal(paths.journalFile);
  try {
    return journal.list().length;
  } finally {
    journal.close();
  }
}

/** Whether the service starts at login; left out where there is no service (or it cannot be read). */
function autostartState(paths: AgentPaths): Autostart | undefined {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return undefined;
  try {
    return daemonStatus(paths.dataDir).autostart;
  } catch {
    return undefined;
  }
}

function cmdStatus(argv: string[], paths: AgentPaths): void {
  const json = jsonFlag(argv, 'status');
  if (json) {
    // A program asks "is it set up?" before anything else, so no login is an answer, not an error.
    if (!configExists(paths.configFile)) {
      printJson({ loggedIn: false, version: AGENT_VERSION, dataDir: paths.dataDir, localDir: paths.localDir } satisfies AgentStatusJson);
      return;
    }
    const config = loadConfig(paths.configFile);
    const pid = lockHolder(paths.lockFile);
    printJson({
      loggedIn: true,
      version: AGENT_VERSION,
      agentId: config.agentId,
      workspaceId: config.workspaceId,
      hubUrl: config.hubUrl,
      running: pid !== null,
      pid,
      writes: config.writes,
      dataDir: paths.dataDir,
      localDir: paths.localDir,
      logsDir: paths.logsDir,
      profiles: config.profiles.map((name) => ({ name, chromeProfile: existsSync(profileDir(paths.browsersDir, name)) })),
      pending: pid === null ? pendingResults(paths) : null,
      autostart: autostartState(paths),
    } satisfies AgentStatusJson);
    return;
  }
  const config = loadConfig(paths.configFile);
  const pid = lockHolder(paths.lockFile);
  console.log(`agent      ${config.agentId} (version ${AGENT_VERSION})`);
  console.log(`workspace  ${config.workspaceId}`);
  console.log(`hub        ${config.hubUrl}`);
  console.log(`running    ${pid === null ? 'no' : `yes (pid ${pid})`}`);
  console.log(`writes     ${writesLine(config.writes)}`);
  console.log(`data dir   ${paths.dataDir}`);
  for (const name of config.profiles) console.log(`profile    ${name} ${profileState(paths, name)}`);
  if (pid === null) console.log(`pending    ${pendingResults(paths)} result(s) waiting for the hub`);
}

async function cmdDoctor(argv: string[], paths: AgentPaths): Promise<number> {
  const json = jsonFlag(argv, 'doctor');
  const { checks, profiles } = await doctorReport({ paths, version: AGENT_VERSION });
  if (json) printJson({ checks, profiles: profiles.map(loginJson) } satisfies DoctorJson);
  else for (const c of checks) console.log(`${c.status.toUpperCase().padEnd(4)} ${c.name}: ${c.detail}`);
  return checks.some((c) => c.status === 'fail') ? 1 : 0;
}

/** Whether the profile has a Chrome directory yet; a job on one without it reports NEED_LOGIN. */
function profileState(paths: AgentPaths, name: string): string {
  return existsSync(profileDir(paths.browsersDir, name)) ? '(Chrome profile set up)' : `(no Chrome profile yet: run \`gomfeed profile open ${quoteName(name)}\` and log in)`;
}

async function cmdSetup(argv: string[], paths: AgentPaths): Promise<number> {
  const req = parseSetup(argv);
  return runSetup(req, paths, {
    login: async (r) => {
      const config = await login(r, { paths });
      printLoggedIn(config);
      return config;
    },
    openProfile: (name) => openProfile(name, paths),
    waitForEnter: (prompt) => waitForEnter(prompt),
    doctor: () => runDoctor({ paths, version: AGENT_VERSION }),
    startDaemon: () => daemonAction('start', paths),
    say: (line) => console.log(line),
  });
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(AGENT_VERSION);
    return 0;
  }
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    console.log(USAGE);
    return command ? 0 : 2;
  }
  const paths = resolvePaths();
  switch (command) {
    case 'setup':
      return cmdSetup(rest, paths);
    case 'login':
      await cmdLogin(rest, paths);
      return 0;
    case 'auth':
      await cmdAuth(rest, paths);
      return 0;
    case 'daemon':
      return cmdDaemon(rest, paths);
    case 'update':
      await cmdUpdate(rest, paths);
      return 0;
    case 'run':
      if (rest.length) throw new AgentError('BAD_INPUT', '`run` takes no arguments', USAGE);
      return cmdRun(paths);
    case 'status':
      cmdStatus(rest, paths);
      return 0;
    case 'doctor':
      return cmdDoctor(rest, paths);
    case 'writes':
      cmdWrites(rest, paths);
      return 0;
    case 'profile':
      await cmdProfile(rest, paths);
      return 0;
    default:
      throw new AgentError('BAD_INPUT', `unknown command "${command}"`, USAGE);
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (err) {
  if (err instanceof AgentError) {
    printError(err);
    process.exitCode = 2;
  } else {
    console.error(`INTERNAL: ${errorMessage(err)}`);
    process.exitCode = 1;
  }
}
