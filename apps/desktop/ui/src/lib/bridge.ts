/**
 * The window's only way to the app: the commands the Rust side declares, each taking nothing or an
 * enum, and the events it sends. Names and shapes mirror src-tauri/src/wizard.rs and host.rs.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

export type Lang = 'vi' | 'en';
export type Step = 'moveToApplications' | 'chrome' | 'install' | 'login' | 'networks' | 'finish' | 'done';
export type Verdict = 'missing' | 'tooOld' | 'older' | 'current';
export type Action = 'retry' | 'loginAgain' | 'installChrome' | 'reinstall' | 'openLogs';
/** A part of the documentation on the server's connected services and accounts. */
export type Guide = 'youtube' | 'mail' | 'llm' | 'firecrawl' | 'serper' | 'accounts';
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
export type Screen = 'chooseRole' | 'member' | 'server';

export interface WindowState {
  lang: Lang;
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

/** Upkeep that stops the server while it runs. */
export type ServerTask = 'update' | 'restore' | 'backup' | 'delete';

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

export type LogSource = 'postgres' | 'hub' | 'web' | 'supervisor';
export type LogLevel = 'info' | 'warn' | 'error';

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
}

export interface Backup {
  name: string;
  /** When it was taken (ISO). */
  at: string;
  bytes: number;
  /** In the data folder, or only in the folder the user chose. */
  place: 'data' | 'folder';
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

/** A rejected command always carries a UiError; anything else becomes the generic one. */
export function asUiError(err: unknown): UiError {
  if (err && typeof err === 'object' && 'key' in err && 'action' in err) return err as UiError;
  return { code: 'INTERNAL', key: 'internal', action: 'openLogs', detail: String(err) };
}

export const bridge = {
  appState: () => invoke<WindowState>('app_state'),
  /** Kept for the next runs; the server role starts the server at once. */
  chooseRole: (role: Role) => invoke<void>('choose_role', { role }),
  serverState: () => invoke<ServerState>('server_state'),
  startServerAgain: () => invoke<void>('start_server_again'),
  serverData: () => invoke<ServerData>('server_data'),
  /** Looks for a newer server and moves to it; resolves once it runs. */
  checkServerUpdate: () => invoke<Checked>('check_server_update'),
  restoreBackup: (name: string) => invoke<void>('restore_backup', { name }),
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
  serverPrefs: () => invoke<ServerPrefs>('server_prefs'),
  /** Applied at once: start at login with the system, access from the network by restarting the web app. */
  saveServerPrefs: (prefs: ServerPrefs) => invoke<ServerPrefs>('save_server_prefs', { prefs }),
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
  onInstallLog: (cb: (line: string) => void): Promise<UnlistenFn> => listen<string>('install-log', (e) => cb(e.payload)),
  onLoginUrl: (cb: () => void): Promise<UnlistenFn> => listen('login-url', () => cb()),
  onShown: (cb: () => void): Promise<UnlistenFn> => listen('wizard-shown', () => cb()),
  /** Closing hides the window; the tray stays (or the app ends when it only asked to be moved). */
  close: () => getCurrentWindow().close(),
};

export type Bridge = typeof bridge;
