// Where the agent keeps its data, where it is installed, and where its Chrome profiles and commands live.
import { homedir } from 'node:os';
import { dirname as hostDirname, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_FILES } from './release-contract.ts';

export const APP_DIR_NAME = 'gomfeed-agent';

export interface AgentPaths {
  /** Per-user data: config, credentials, journal, logs. Never inside `versions/`, so updates keep it. */
  dataDir: string;
  configFile: string;
  credentialsFile: string;
  journalFile: string;
  lockFile: string;
  logsDir: string;
  /** `gomfeed daemon stop|restart|remove` and `auth logout` create it to ask a running agent to finish and exit. */
  drainRequestFile: string;
  /** Per-user, never roaming (a version is ~166 MB): the update area and the Chrome profiles. Same as `dataDir` except on Windows. */
  localDir: string;
  /** `<local>/updates`: versions downloaded by self-update and the launcher's pointer and state files. */
  updatesDir: string;
  /**
   * Packaged: the read-only install root the launcher passes in `AGENT_INSTALL_ROOT` (it holds the launcher
   * and the installer's base version). From source: the data dir.
   */
  installDir: string;
  /** `<local>/browsers`: one Chrome data directory per profile (`<name>/`), with its lock and marker files. */
  browsersDir: string;
  /** Entry of the browser commands the command host runs: `versions/<v>/browser-commands/index.js` packaged, `packages/browser-commands/index.js` in the repo. */
  commandsEntry: string;
  /** The command host the runner spawns per command: `versions/<v>/command-host.mjs` packaged, `src/browser/command-host.ts` from source. */
  commandHostEntry: string;
  packaged: boolean;
  /** Packaged only: the `versions/<v>/` directory this agent runs from, under the install root or the update area. */
  versionDir: string | null;
  /** Packaged only: the launcher binary the OS service starts. */
  launcher: string | null;
}

export interface PathEnv {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  home: string;
  /** Directory of the running agent module: `apps/agent/src` from source, `versions/<v>` when bundled. */
  moduleDir: string;
}

/** Path functions of the target platform, so the result does not depend on the machine computing it. */
const pathsOf = (platform: NodeJS.Platform) => (platform === 'win32' ? win32 : posix);

const defaultPathEnv = (): PathEnv => ({
  env: process.env,
  platform: process.platform,
  home: homedir(),
  moduleDir: hostDirname(fileURLToPath(import.meta.url)),
});

export function dataDirFor(e: Pick<PathEnv, 'env' | 'platform' | 'home'>): string {
  const { join, resolve } = pathsOf(e.platform);
  const override = e.env.GOMFEED_AGENT_HOME?.trim();
  if (override) return resolve(override);
  if (e.platform === 'darwin') return join(e.home, 'Library', 'Application Support', APP_DIR_NAME);
  if (e.platform === 'win32') return join(e.env.APPDATA?.trim() || join(e.home, 'AppData', 'Roaming'), APP_DIR_NAME);
  const xdg = e.env.XDG_DATA_HOME?.trim();
  return join(xdg || join(e.home, '.local', 'share'), APP_DIR_NAME);
}

/** `%LOCALAPPDATA%\\gomfeed-agent` on Windows; the data dir everywhere else and under `GOMFEED_AGENT_HOME`. */
export function localDirFor(e: Pick<PathEnv, 'env' | 'platform' | 'home'>): string {
  const { join } = pathsOf(e.platform);
  if (e.platform !== 'win32' || e.env.GOMFEED_AGENT_HOME?.trim()) return dataDirFor(e);
  return join(e.env.LOCALAPPDATA?.trim() || join(e.home, 'AppData', 'Local'), APP_DIR_NAME);
}

export const updatesDirFor = (e: Pick<PathEnv, 'env' | 'platform' | 'home'>): string => pathsOf(e.platform).join(localDirFor(e), 'updates');

export function resolvePaths(overrides: Partial<PathEnv> = {}): AgentPaths {
  const e = { ...defaultPathEnv(), ...overrides };
  const { basename, dirname, join, resolve } = pathsOf(e.platform);
  const dataDir = dataDirFor(e);
  const localDir = localDirFor(e);
  // A bundled agent lives at `<root>/versions/<v>/agent.mjs`, where the root is the install root or the
  // update area. The launcher names the install root in AGENT_INSTALL_ROOT; without it the root is assumed.
  const packaged = basename(dirname(e.moduleDir)) === 'versions';
  const installRoot = e.env.AGENT_INSTALL_ROOT?.trim();
  const installDir = packaged ? (installRoot ? resolve(installRoot) : dirname(dirname(e.moduleDir))) : dataDir;
  return {
    dataDir,
    configFile: join(dataDir, 'config.json'),
    credentialsFile: join(dataDir, 'credentials'),
    journalFile: join(dataDir, 'journal.db'),
    lockFile: join(dataDir, DATA_FILES.agentLock),
    logsDir: join(dataDir, 'logs'),
    drainRequestFile: join(dataDir, DATA_FILES.drainRequest),
    localDir,
    updatesDir: join(localDir, 'updates'),
    installDir,
    browsersDir: join(localDir, 'browsers'),
    commandsEntry: packaged ? join(e.moduleDir, 'browser-commands', 'index.js') : resolve(e.moduleDir, '..', '..', '..', 'packages', 'browser-commands', 'index.js'),
    commandHostEntry: packaged ? join(e.moduleDir, 'command-host.mjs') : join(e.moduleDir, 'browser', 'command-host.ts'),
    packaged,
    versionDir: packaged ? e.moduleDir : null,
    launcher: packaged ? join(installDir, e.platform === 'win32' ? 'launcher.exe' : 'launcher') : null,
  };
}
