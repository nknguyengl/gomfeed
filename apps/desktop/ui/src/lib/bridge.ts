/**
 * The window's only way to the app: the commands the Rust side declares, each taking nothing or an
 * enum, and the events it sends. Names and shapes mirror src-tauri/src/wizard.rs and host.rs.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

export type Lang = 'vi' | 'en';
/** The language chosen in the app: the system's, or one of the app's own. */
export type LangPref = 'system' | 'vi' | 'en';
export type Step = 'moveToApplications' | 'chrome' | 'install' | 'login' | 'networks' | 'finish' | 'done';
export type Verdict = 'missing' | 'tooOld' | 'older' | 'current';
export type Action = 'retry' | 'loginAgain' | 'installChrome' | 'reinstall' | 'copyDetails';
/** A part of the documentation on the server's connected services and accounts. */
export type Guide = 'youtube' | 'mail' | 'llm' | 'firecrawl' | 'serper' | 'accounts' | 'usageStats';
export type LinkKind =
  | 'hub'
  | 'chromeDownload'
  | 'logs'
  | 'tailscaleAdmin'
  | 'shareLink'
  | { guide: Guide };

export interface UiError {
  code: string;
  /** The message key under `errors.`. */
  key: string;
  action: Action;
  /** The agent's own words, for the details line. */
  detail: string;
}

export interface ProfileLogin {
  name: string;
  windowOpen: boolean;
  /** null while unknown: the window is closed or could not be read. */
  networks: string[] | null;
}

export interface WizardState {
  lang: Lang;
  appVersion: string;
  step: Step;
  verdict: Verdict;
  source: 'script' | null;
  engineVersion: string | null;
  profile: string | null;
  profileLogin: ProfileLogin | null;
  running: boolean;
  /** The tray asked to turn posting comments on: the window asks the member first. */
  confirmWrites: boolean;
  error: UiError | null;
  /** The Gomfeed the agent is logged in to, or was last. */
  hubUrl: string | null;
  /** On the computer that runs Gomfeed, its address: the agent logs in to it and no address is asked. */
  localHub: string | null;
}

export interface Check {
  name: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
}

export interface FinishResult {
  checks: Check[];
  started: boolean;
}

/** What this computer is for: a member's agent, or the whole Gomfeed server. */
export type Role = 'member' | 'server';
/** `agent`: the window of the server's computer's own agent, which shows the member window's tabs. */
export type Screen = 'chooseRole' | 'member' | 'server' | 'agent';

export interface WindowState {
  /** The language the app shows now. */
  lang: Lang;
  /** The language the person chose, which may be the system's. */
  language: LangPref;
  appVersion: string;
  screen: Screen;
}

export type Phase = 'stopped' | 'starting' | 'running' | 'stopping' | 'failed';
export type Health = 'stopped' | 'starting' | 'up' | 'down';

export interface ServerStatus {
  phase: Phase;
  postgres: Health;
  hub: Health;
  web: Health;
  /** The web app's address on this computer, while it runs. */
  url: string | null;
  awake: boolean;
}

/** A step of a server start, update or restore; a download counts bytes. */
export type ServerStep =
  | { step: 'download'; got: number; total: number }
  | { step: 'unpack' | 'database' | 'migrate' | 'hub' | 'web' | 'backup' | 'restore' };

/** Upkeep: a check or a download leaves the server running, the others stop it while they run. */
export type ServerTask = 'check' | 'download' | 'update' | 'restore' | 'import' | 'backup' | 'delete';

/** Tasks that leave the server running. */
export const QUIET_TASKS: readonly ServerTask[] = ['check', 'download', 'backup'];

export interface ServerState {
  status: ServerStatus;
  /** A start runs, from before its first step until it ends. */
  starting: boolean;
  step: ServerStep | null;
  /** The update, restore, backup or delete running now. */
  task: ServerTask | null;
  /** The version an update in progress moves to. */
  updateTo: string | null;
  error: UiError | null;
  /** What the server keeps on this computer, in bytes. */
  dataBytes: number | null;
  /** The server is shared on the internet now. */
  sharing: boolean;
  /** The newer server the last check found. */
  updateAvailable: string | null;
  /** Seconds since the running server finished starting. */
  uptimeSecs: number | null;
  /** Postgres, the hub, the web app and this computer's agent, in that order. */
  services: ServiceUse[];
  /** The web app's address on the local network, while that access is on and the server runs. */
  lanUrl: string | null;
  /** The public address while sharing works. */
  publicUrl: string | null;
  /** The backups kept in the data folder: part of `dataBytes`. */
  backupBytes: number | null;
  backupCount: number | null;
  /** Free space on the disk that holds the data. */
  freeBytes: number | null;
  dataDir: string | null;
}

/** A part of the server that restarts on its own. */
export type ServerPart = 'postgres' | 'hub' | 'web';

/** What one part uses while it runs; the agent has no port. */
export interface ServiceUse {
  name: ServerPart | 'agent';
  port: number | null;
  memBytes: number | null;
}

export type LogSource = 'postgres' | 'hub' | 'web' | 'supervisor' | 'agent' | 'launcher';
export type LogLevel = 'info' | 'warn' | 'error';

/** What a diagnostic bundle can lack (`diagnostics::Part`). */
export type DiagnosticPart =
  | 'agentStatus'
  | 'doctor'
  | 'agentLog'
  | 'hubLog'
  | 'webLog'
  | 'postgresLog'
  | 'supervisorLog'
  | 'accounts'
  | 'failedReads';

/** A bundle that was saved, with the parts it could not read. */
export interface SavedDiagnostics {
  missing: DiagnosticPart[];
}

export interface LogLine {
  /** Milliseconds since the Unix epoch. */
  at: number;
  source: LogSource;
  level: LogLevel;
  /** With anything that looks like a key masked. */
  text: string;
}

/** The app's own choices for the server role. */
export interface ServerPrefs {
  openAtLogin: boolean;
  keepRunning: boolean;
  lanAccess: boolean;
  /** Sharing that was on when the app quit turns on again at its next start. */
  shareOnStart: boolean;
  /** Looks for a newer server once a day. */
  autoCheck: boolean;
  /** Downloads a newer server it found, without installing it. */
  autoDownload: boolean;
  /** Installs a downloaded server while nobody uses it. */
  autoInstall: boolean;
  channel: Channel;
}

/** Finished server releases only, or test releases too. */
export type Channel = 'stable' | 'beta';

/** A newer server a check found. Its notes are plain text, never markup. */
export interface Available {
  version: string;
  notes: string;
  /** When it was published (ISO). */
  publishedAt: string | null;
  bytes: number | null;
}

/** What changed the server in use. */
export type Change = 'firstInstall' | 'update' | 'rollback' | 'dockerImport' | 'restore';

/** One change of the server in use. */
export interface InstallEntry {
  version: string;
  /** ISO. */
  at: string;
  change: Change;
  /** The version before, for an update or a roll back. */
  from: string | null;
}

/** What the update tab shows. */
export interface UpdateState {
  version: string | null;
  builtFor: string;
  available: Available | null;
  /** A newer server downloaded and not installed yet. */
  downloaded: string | null;
  /** The downloaded server the next start installs. */
  installOnQuit: string | null;
  /** When the last check ran (ISO). */
  checkedAt: string | null;
  /** A newer server that needs a newer app. */
  appTooOld: string | null;
  task: ServerTask | null;
  failure: UiError | null;
  /** Too little free disk: downloads and updates wait. */
  lowDisk: boolean;
  /** Newest first. */
  history: InstallEntry[];
}

/** What the app itself is doing about its own update. */
export type AppUpdateTask =
  | { kind: 'checking' }
  /** `total` is null when the download page does not say the size. */
  | { kind: 'downloading'; got: number; total: number | null }
  | { kind: 'installing' };

/** A newer app the last check found. */
export interface AppUpdateFound {
  version: string;
  /** Plain text; never read as markup. */
  notes: string | null;
  /** ISO, as the release says it. */
  date: string | null;
}

/** The app's own update, apart from the server's. */
export interface AppUpdateState {
  /** The app version in use. */
  current: string;
  /** When the last check ended (ISO); forgotten when the app quits. */
  checkedAt: string | null;
  available: AppUpdateFound | null;
  task: AppUpdateTask | null;
  /** The last check or install the person asked for that failed. */
  failure: UiError | null;
}

export interface Backup {
  name: string;
  /** When it was taken (ISO). */
  at: string;
  bytes: number;
  /** In the data folder, or only in the folder the user chose. */
  place: 'data' | 'folder';
  kind: BackupKind;
  /** The server that made it, when known. */
  serverVersion: string | null;
  /** A bundle that needs its password to be restored. */
  encrypted: boolean;
}

/** Who made a backup: the schedule, the app before an update or a restore, or the person. */
export type BackupKind = 'auto' | 'beforeUpdate' | 'manual';

/** When the automatic backup runs, in the computer's own time. */
export interface Schedule {
  enabled: boolean;
  every: 'daily' | 'weekly';
  /** For `weekly`: 1 is Monday, 7 is Sunday. */
  weekday: number;
  /** `HH:MM`, 24-hour. */
  at: string;
}

export interface BackupSettings {
  /** The folder each backup is also copied to. */
  folder: string | null;
  schedule: Schedule;
  /** How many automatic backups are kept. */
  keep: number;
  keepMax: number;
  /** Whether an automatic backup's copy holds the configuration and keys. */
  withConfig: boolean;
  /** When the next automatic backup runs, none while the schedule is off. */
  nextAt: string | null;
}

/** What a backup bundle says about itself. */
export interface Manifest {
  format: number;
  kind: BackupKind;
  createdAt: string;
  serverVersion: string;
  appVersion: string;
  withConfig: boolean;
}

/** A backup file chosen on the disk. */
export interface ChosenBackup {
  name: string;
  /** It needs its password, which also hides what it holds. */
  encrypted: boolean;
  /** None for a bare dump or a bundle with a password. */
  manifest: Manifest | null;
}

/** What a restore did: whether the key reads the restored secrets, and the backup of the data it replaced. */
export interface Restored {
  keys: 'readable' | 'unreadable' | 'unchecked';
  before: string;
}

export type DockerPart = 'dump' | 'env' | 'keyFile';

/** A Docker install's files chosen so far, by name, and what its `.env` gives; never a key. */
export interface DockerChoice {
  dump: string | null;
  env: string | null;
  keyFile: string | null;
  /** The file the `.env` takes its encryption key from, as it names it. */
  keyFileNamed: string | null;
  /** The variables of the `.env` taken as this server's settings. */
  settings: string[];
  problem: UiError | null;
  ready: boolean;
}

/** The server's version, backups and upkeep, for the data section. */
export interface ServerData {
  version: string | null;
  builtFor: string;
  backups: Backup[];
  backupFolder: string | null;
  appTooOld: string | null;
  failure: UiError | null;
  backupError: UiError | null;
  lowDisk: boolean;
}

/** Where turning sharing on stands: each step the person takes, then on, or lost once it stopped working. */
export type ShareStep = 'off' | 'login' | 'connect' | 'approve' | 'working' | 'on' | 'lost';

/** The tunnel's computer on the tailnet, as its last report named it. */
export interface Tailnet {
  /** Its name on the tailnet: the first part of the public address's host. */
  machine: string;
  /** The Tailscale account it is signed in to; an older tunnel does not say. */
  account: string | null;
  /** When its key expires (RFC 3339), or null when it never does. */
  keyExpiry: string | null;
}

/** Sharing the server on the internet through Tailscale. */
export interface ShareState {
  step: ShareStep;
  /** The public address while sharing is on. */
  url: string | null;
  /** The step has a page to open again (`openLink('shareLink')`). */
  hasLink: boolean;
  /** Days until this computer's Tailscale key expires, once few are left. */
  keyDays: number | null;
  error: UiError | null;
  /** A turning on runs, maybe started before the window opened. */
  pending: boolean;
  /** The tunnel has a Tailscale sign-in to forget (`shareSignOut`). */
  signedIn: boolean;
  /** The tunnel's computer while sharing is on or lost. The window reads a missing one as null. */
  node: Tailnet | null;
}

export type Checked = { outcome: 'upToDate' } | { outcome: 'updated'; version: string };

/** A setting of the services the hub is connected to (`integrations::Field`). */
export type Field =
  | 'youtubeKey'
  | 'resendKey'
  | 'mailFrom'
  | 'llmKind'
  | 'llmBaseUrl'
  | 'llmKey'
  | 'llmModelClassify'
  | 'llmModelDetect'
  | 'llmModelScore'
  | 'llmModelDraft'
  | 'llmModelSuggestIndustry'
  | 'firecrawlKey'
  | 'serperKey';

/** The settings that are keys: the window only learns whether each is set. */
export const SECRET_FIELDS: readonly Field[] = ['youtubeKey', 'resendKey', 'llmKey', 'firecrawlKey', 'serperKey'];

export type LlmKind = 'ollama' | 'anthropic' | 'openai_compatible';

/** The connected services as saved: settings that are not keys, which keys are set, the administrators. */
export interface Integrations {
  values: Partial<Record<Field, string>>;
  keysSet: Field[];
  /** Account ids. */
  admins: string[];
}

/** A change: a key left out keeps the saved one, `clear` removes keys, another setting given empty is removed. */
export interface IntegrationsChange {
  values?: Partial<Record<Field, string>>;
  clear?: Field[];
  /** When given, replaces the administrators. */
  admins?: string[];
}

/** A setting the hub refused: `field` is a Field, or `admins`. */
export interface Issue {
  field: Field | 'admins';
  reason: 'invalid' | 'required' | 'notUsed';
}

export interface Account {
  id: string;
  email: string;
  name: string;
  createdAt: string;
  /** Workspaces the account belongs to. */
  workspaces: number;
  admin: boolean;
}

export interface Accounts {
  accounts: Account[];
  adminsMax: number;
}

/** Why the hub's model did not answer to a key check (`integrations::KeyProblem`). */
export type KeyProblem = 'AUTH' | 'BLOCKED' | 'TIMEOUT' | 'UNREACHABLE' | 'CONFIG' | 'FAILED';

/** What a key check of the hub's model found. */
export type KeyCheck = { ok: true } | { ok: false; code: KeyProblem };

/** The settings a `.env` file holds, and the names of its variables left out (never their values). */
export interface EnvImport {
  values: Partial<Record<Field, string>>;
  skipped: string[];
}

/** The workspace a member's computer works for. */
export interface MemberAccount {
  /** null when the Gomfeed server could not say (offline, or too old). */
  workspaceName: string | null;
  workspaceId: string;
  hubUrl: string | null;
  ownerName: string | null;
  agentId: string;
}

export interface MemberProfile {
  name: string;
  /** The profile has its Chrome folder: it was opened at least once. */
  chromeProfile: boolean;
  /** The networks its open window is logged in to; null while unknown (window closed). */
  networks: string[] | null;
  windowOpen: boolean;
}

/** What the tray says of a member's computer. */
export type TrayState = 'notInstalled' | 'needsUpdate' | 'needGomfeedLogin' | 'needNetworkLogin' | 'running' | 'paused' | 'unknown';

export interface MemberState {
  tray: TrayState;
  loggedIn: boolean;
  account: MemberAccount | null;
  profiles: MemberProfile[];
  /** The background agent and the app start at login (on the server's computer, the agent alone); null while it cannot be set yet. */
  autostart: boolean | null;
  /** This computer runs Gomfeed too: removing Gomfeed is not offered, and the switch starts the agent only. */
  server: boolean;
  running: boolean;
  engineVersion: string | null;
  appVersion: string;
  logsDir: string | null;
  error: UiError | null;
}

export type PreviousOutcome = 'revoked' | 'alreadyGone' | 'kept';

export interface PreviousAgent {
  agentId: string | null;
  outcome: PreviousOutcome;
  reason: string | null;
}

export interface SwitchResult {
  /** The workspace logged in to: the one left again when the member approved that one. */
  workspaceId: string;
  /** The agent of the workspace left; null when there was none. */
  previous: PreviousAgent | null;
  restartFailed: boolean;
}

export interface UninstallResult {
  /** null when the computer was not logged in. */
  revoked: boolean | null;
  revokeError: UiError | null;
  dataDeleted: boolean;
  /** The data folders that could not be deleted, with why. */
  dataLeft: string[];
}

/** A rejected command always carries a UiError; anything else becomes the generic one. */
export function asUiError(err: unknown): UiError {
  if (err && typeof err === 'object' && 'key' in err && 'action' in err) return err as UiError;
  return { code: 'INTERNAL', key: 'internal', action: 'copyDetails', detail: String(err) };
}

export const bridge = {
  appState: () => invoke<WindowState>('app_state'),
  /** Kept for the next runs; the server role starts the server at once. */
  chooseRole: (role: Role) => invoke<void>('choose_role', { role }),
  serverState: () => invoke<ServerState>('server_state'),
  startServerAgain: () => invoke<void>('start_server_again'),
  serverData: () => invoke<ServerData>('server_data'),
  updateState: () => invoke<UpdateState>('update_state'),
  /** Looks for a newer server on the chosen channel; installs nothing. */
  checkForUpdate: () => invoke<Available | null>('check_for_update'),
  /** Downloads the newer server found, beside the one in use; resolves with its version. */
  downloadUpdate: () => invoke<string>('download_update'),
  /** Backs up, then moves to the newer server; resolves once it runs, or once the version before is back. */
  installUpdate: () => invoke<Checked>('install_update'),
  /** Installs the downloaded server at the next start, or forgets that choice. */
  installUpdateOnQuit: (on: boolean) => invoke<void>('install_update_on_quit', { on }),
  /** Backs the data up first; a backup with a password needs it. */
  restoreBackup: (name: string, password: string | null) => invoke<Restored>('restore_backup', { name, password }),
  /** Resolves with the new backup's name. The password is never kept. */
  backUpNow: (withConfig: boolean, password: string | null) => invoke<string>('back_up_now', { withConfig, password }),
  deleteBackup: (name: string) => invoke<void>('delete_backup', { name }),
  backupSettings: () => invoke<BackupSettings>('backup_settings'),
  saveBackupSettings: (schedule: Schedule, keep: number, withConfig: boolean) =>
    invoke<void>('save_backup_settings', { schedule, keep, withConfig }),
  /** Null when the dialog was closed. */
  chooseBackupFile: () => invoke<ChosenBackup | null>('choose_backup_file'),
  /** Restores the file `chooseBackupFile` picked. */
  restoreFromFile: (password: string | null) => invoke<Restored>('restore_from_file', { password }),
  /** Resolves with the file written, or null when no folder was picked. */
  exportBackup: (name: string, withConfig: boolean, password: string | null) =>
    invoke<string | null>('export_backup', { name, withConfig, password }),
  revealBackup: (name: string) => invoke<void>('reveal_backup', { name }),
  dockerChoice: () => invoke<DockerChoice>('docker_choice'),
  /** A closed dialog keeps what was chosen. */
  chooseDockerFile: (part: DockerPart) => invoke<DockerChoice>('choose_docker_file', { part }),
  /** Backs the data up, then replaces it with the Docker install's. */
  importDocker: () => invoke<Restored>('import_docker'),
  /** The folder picked, or null when the dialog was closed. */
  chooseBackupFolder: () => invoke<string | null>('choose_backup_folder'),
  clearBackupFolder: () => invoke<void>('clear_backup_folder'),
  /** `confirm` is the word the window asked for; the window then asks for a role again. */
  deleteServerData: (confirm: string) => invoke<void>('delete_server_data', { confirm }),
  shareState: () => invoke<ShareState>('share_state'),
  /** Goes as far as it can without the person; resolves once on, or at a step left to them. */
  shareOn: () => invoke<void>('share_on'),
  /** Also cancels a wait for a sign-in or an approval. */
  shareOff: () => invoke<void>('share_off'),
  /** The public address as a QR code: one string of `1` (dark) and `0` per row. */
  shareQr: () => invoke<string[] | null>('share_qr'),
  /** Turns sharing off and forgets the tunnel's Tailscale sign-in; the next turning on signs in again. */
  shareSignOut: () => invoke<void>('share_sign_out'),
  integrationsState: () => invoke<Integrations>('integrations_state'),
  /** Saved once the hub accepts it, the hub restarted with it; else what the hub refused, nothing saved. */
  saveIntegrations: (change: IntegrationsChange) => invoke<{ issues: Issue[] }>('save_integrations', { change }),
  /** Asks the hub's model, set as the change would set it, whether it answers; saves nothing. */
  checkLlmKey: (change: IntegrationsChange) => invoke<KeyCheck>('check_llm_key', { change }),
  /** Reads a `.env` file the person picks; null when the picker was closed. Saves nothing. */
  importEnvFile: () => invoke<EnvImport | null>('import_env_file'),
  serverAccounts: () => invoke<Accounts>('server_accounts'),
  /** Opens the browser on a one-time page to set the account's new password; the link never reaches the window. */
  openResetLink: (userId: string) => invoke<void>('open_reset_link', { userId }),
  /** Stops the server; sharing stays on for the next start. */
  stopServer: () => invoke<void>('stop_server'),
  /** Stops the whole server and starts it again; resolves once it runs. */
  restartServer: () => invoke<void>('restart_server'),
  /** Restarts one part; Postgres brings the hub and the web app back with it. */
  restartService: (name: ServerPart) => invoke<void>('restart_service', { name }),
  /** The newest lines at `level` or worse, oldest first; `source` null reads them all. */
  serverLogs: (source: LogSource | null, level: LogLevel, limit: number) =>
    invoke<LogLine[]>('server_logs', { source, level, limit }),
  openLogsFolder: () => invoke<void>('open_logs_folder'),
  /** The agent's logs folder, as `MemberState.logsDir` shows it. */
  openAgentLogs: () => invoke<void>('open_agent_logs'),
  /** The newest `limit` lines of this computer's agent logs at `level` or worse, oldest first, keys masked. */
  agentLogs: (level: LogLevel, limit: number) => invoke<LogLine[]>('agent_logs', { level, limit }),
  /** Asks where to save the server's diagnostic bundle and writes it; null when the dialog was closed. */
  saveServerDiagnostics: () => invoke<SavedDiagnostics | null>('save_server_diagnostics'),
  /** The same for this computer's agent. */
  saveAgentDiagnostics: () => invoke<SavedDiagnostics | null>('save_agent_diagnostics'),
  /** Shows the bundle this window saved last in Finder or Explorer. */
  revealDiagnostics: () => invoke<void>('reveal_diagnostics'),
  /** The server's computer: opens the window of its own agent, or brings it forward. */
  openAgentWindow: () => invoke<void>('open_agent_window'),
  serverPrefs: () => invoke<ServerPrefs>('server_prefs'),
  /** Applied at once: start at login with the system, access from the network by restarting the web app. */
  saveServerPrefs: (prefs: ServerPrefs) => invoke<ServerPrefs>('save_server_prefs', { prefs }),
  setLanguage: (language: LangPref) => invoke<WindowState>('set_language', { language }),
  /** Whether the app sends anonymous install statistics. */
  usageStats: () => invoke<boolean>('usage_stats'),
  /** Resolves with the saved value. */
  setUsageStats: (on: boolean) => invoke<boolean>('set_usage_stats', { on }),
  onServerProgress: (cb: (step: ServerStep) => void): Promise<UnlistenFn> => listen<ServerStep>('server-progress', (e) => cb(e.payload)),
  onServerChanged: (cb: () => void): Promise<UnlistenFn> => listen('server-changed', () => cb()),
  wizardState: (networksSkipped: boolean) => invoke<WizardState>('wizard_state', { networksSkipped }),
  installEngine: () => invoke<void>('install_engine'),
  /** A member's login to the address typed (empty: the one built into the agent). */
  login: (url: string | null) => invoke<void>('login', { url }),
  reopenLoginPage: () => invoke<boolean>('reopen_login_page'),
  cancel: () => invoke<boolean>('cancel'),
  openProfile: () => invoke<void>('open_profile'),
  profileStatus: () => invoke<ProfileLogin | null>('profile_status'),
  finish: () => invoke<FinishResult>('finish'),
  /** The member's answer to "turn posting on?"; the only way the app turns posting on. */
  answerWrites: (accept: boolean) => invoke<void>('answer_writes', { accept }),
  openLink: (kind: LinkKind) => invoke<boolean>('open_link', { kind }),
  memberState: () => invoke<MemberState>('member_state'),
  /** Logs in to the workspace approved in the browser (`onLoginUrl`); the one left is revoked. `cancel` stops it. */
  switchWorkspace: () => invoke<SwitchResult>('switch_workspace'),
  /** Pauses the background agent, or starts it again, as the tray does. */
  setPaused: (paused: boolean) => invoke<void>('set_paused', { paused }),
  /** The sidebar's room and, on macOS, the title bar it draws under; the setup steps keep the system's. */
  fitMemberWindow: (controls: boolean) => invoke<void>('fit_member_window', { controls }),
  /** `revoke` fails, keeping the login, when the Gomfeed server cannot revoke this computer. */
  signOut: (revoke: boolean) => invoke<void>('sign_out', { revoke }),
  /** Resolves with the profiles afterwards. */
  addProfile: (name: string) => invoke<string[]>('add_profile', { name }),
  removeProfile: (name: string) => invoke<string[]>('remove_profile', { name }),
  openProfileNamed: (name: string) => invoke<void>('open_profile_named', { name }),
  setAutostart: (on: boolean) => invoke<void>('set_autostart', { on }),
  /** Removes the engine, and its data when asked; each script line comes as `onUninstallLog`. */
  uninstall: (deleteData: boolean) => invoke<UninstallResult>('uninstall', { deleteData }),
  /** Shows the app itself for the member to remove: Finder on macOS, installed apps on Windows. */
  showAppRemoval: () => invoke<void>('show_app_removal'),
  onUninstallLog: (cb: (line: string) => void): Promise<UnlistenFn> => listen<string>('uninstall-log', (e) => cb(e.payload)),
  onInstallLog: (cb: (line: string) => void): Promise<UnlistenFn> => listen<string>('install-log', (e) => cb(e.payload)),
  onLoginUrl: (cb: () => void): Promise<UnlistenFn> => listen('login-url', () => cb()),
  /** This window was shown or brought forward; the app's other window has its own. */
  onShown: (cb: () => void): Promise<UnlistenFn> => getCurrentWindow().listen('wizard-shown', () => cb()),
  /** The language was changed in the app's other window: this one reads the app's state again. */
  onLanguageChanged: (cb: () => void): Promise<UnlistenFn> => getCurrentWindow().listen('language-changed', () => cb()),
  appUpdateState: () => invoke<AppUpdateState>('app_update_state'),
  /** Looks for a newer app; installs nothing. */
  appUpdateCheck: () => invoke<AppUpdateFound | null>('app_update_check'),
  /** Downloads and installs the newer app, then the app opens again; resolves only when it failed to. */
  appUpdateInstall: () => invoke<void>('app_update_install'),
  onAppUpdate: (cb: (state: AppUpdateState) => void): Promise<UnlistenFn> =>
    listen<AppUpdateState>('app-update', (e) => cb(e.payload)),
  /** True once after the tray asked to see the app's update, for a window that was not listening yet. */
  appUpdateTakeOpen: () => invoke<boolean>('app_update_take_open'),
  /** The tray asked to see the app's update. */
  onAppUpdateOpen: (cb: () => void): Promise<UnlistenFn> => listen('app-update-open', () => cb()),
  /** Closing hides the window; the tray stays (or the app ends when it only asked to be moved). */
  close: () => getCurrentWindow().close(),
};

export type Bridge = typeof bridge;
