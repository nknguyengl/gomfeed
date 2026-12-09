/**
 * The window's only way to the app: the commands the Rust side declares, each taking nothing or an
 * enum, and the events it sends. Names and shapes mirror src-tauri/src/wizard.rs.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

export type Lang = 'vi' | 'en';
export type Step = 'moveToApplications' | 'chrome' | 'install' | 'login' | 'networks' | 'finish' | 'done';
export type Verdict = 'missing' | 'tooOld' | 'older' | 'current';
export type Action = 'retry' | 'loginAgain' | 'installChrome' | 'reinstall' | 'openLogs';
export type LinkKind = 'hub' | 'chromeDownload' | 'logs';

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

/** A rejected command always carries a UiError; anything else becomes the generic one. */
export function asUiError(err: unknown): UiError {
  if (err && typeof err === 'object' && 'key' in err && 'action' in err) return err as UiError;
  return { code: 'INTERNAL', key: 'internal', action: 'openLogs', detail: String(err) };
}

export const bridge = {
  wizardState: (networksSkipped: boolean) => invoke<WizardState>('wizard_state', { networksSkipped }),
  installEngine: () => invoke<void>('install_engine'),
  login: () => invoke<void>('login'),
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
