import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../ui/i18n/en.json';
import viStrings from '../ui/i18n/vi.json';
import type {
  Accounts,
  AppUpdateState,
  BackupSettings,
  Bridge,
  DockerChoice,
  EnvImport,
  Integrations,
  KeyCheck,
  MemberState,
  LangPref,
  LogLevel,
  LogLine,
  SavedDiagnostics,
  LogSource,
  ServerData,
  ServerPrefs,
  ServerState,
  ShareState,
  UiError,
  UpdateState,
  WindowState,
  WizardState,
} from '../ui/src/lib/bridge';
import { fill } from '../ui/src/lib/i18n';
import { Root } from '../ui/src/root';
import { formatBytes, SERVER_POLL_MS } from '../ui/src/server';
import { formatUptime } from '../ui/src/control/status-tab';
import { changeOf } from '../ui/src/control/env-tab';
import { DELETE_WORD, formatWhen } from '../ui/src/control/backup-tab';

afterEach(cleanup);

const RUNNING: ServerState = {
  status: { phase: 'running', postgres: 'up', hub: 'up', web: 'up', url: 'http://127.0.0.1:51234', awake: false },
  starting: false,
  step: null,
  task: null,
  updateTo: null,
  error: null,
  dataBytes: 1_234_000_000,
  sharing: false,
  updateAvailable: null,
  uptimeSecs: 3 * 3600 + 12 * 60,
  services: [
    { name: 'postgres', port: 5433, memBytes: 164_000_000 },
    { name: 'hub', port: 3001, memBytes: 348_000_000 },
    { name: 'web', port: 51234, memBytes: 212_000_000 },
    { name: 'agent', port: null, memBytes: null },
  ],
  lanUrl: null,
  publicUrl: null,
  backupBytes: 300_000_000,
  backupCount: 7,
  freeBytes: 118_000_000_000,
  dataDir: '/Users/me/Library/Application Support/Gomfeed/server',
};

const BACKUP_AT = '2026-12-08T02:00:00.000Z';
const DATA: ServerData = {
  version: '0.2.0',
  builtFor: '0.2.0',
  backups: [
    { name: 'hub-2026-12-08T02-00-00-000Z.dump', at: BACKUP_AT, bytes: 12_000_000, place: 'data', kind: 'auto', serverVersion: '0.2.0', encrypted: false },
    { name: 'hub-2026-11-20T02-00-00-000Z.dump', at: '2026-11-20T02:00:00.000Z', bytes: 9_000_000, place: 'folder', kind: 'manual', serverVersion: null, encrypted: false },
  ],
  backupFolder: null,
  appTooOld: null,
  failure: null,
  backupError: null,
  lowDisk: false,
};

function server(over: Partial<ServerState>, status: Partial<ServerState['status']> = {}): ServerState {
  return { ...RUNNING, ...over, status: { ...RUNNING.status, ...status } };
}

const SHARE_OFF: ShareState = { step: 'off', url: null, hasLink: false, keyDays: null, error: null, pending: false, signedIn: false, node: null };
const PUBLIC = 'https://gomfeed.example.ts.net';

const WIZARD: WizardState = {
  lang: 'en',
  appVersion: '0.2.0',
  step: 'install',
  verdict: 'missing',
  source: null,
  engineVersion: null,
  profile: null,
  profileLogin: null,
  running: false,
  confirmWrites: false,
  error: null,
  hubUrl: null,
  localHub: 'http://127.0.0.1:51234',
};

const PREFS: ServerPrefs = {
  openAtLogin: true,
  keepRunning: true,
  lanAccess: false,
  shareOnStart: true,
  autoCheck: true,
  autoDownload: false,
  autoInstall: false,
  channel: 'stable',
};

/** The app's own update, before any check. */
const APP_UPDATE: AppUpdateState = { current: '0.1.8', checkedAt: null, available: null, task: null, failure: null };

const UPDATE: UpdateState = {
  version: '0.2.0',
  builtFor: '0.2.0',
  available: null,
  downloaded: null,
  installOnQuit: null,
  checkedAt: null,
  appTooOld: null,
  task: null,
  failure: null,
  lowDisk: false,
  history: [{ version: '0.2.0', at: '2026-12-01T00:00:00Z', change: 'firstInstall', from: null }],
};

const BACKUP_SETTINGS: BackupSettings = {
  folder: null,
  schedule: { enabled: true, every: 'daily', weekday: 1, at: '02:00' },
  keep: 7,
  keepMax: 30,
  withConfig: false,
  nextAt: null,
};
const NO_DOCKER: DockerChoice = { dump: null, env: null, keyFile: null, keyFileNamed: null, settings: [], problem: null, ready: false };

const NO_INTEGRATIONS: Integrations = { values: {}, keysSet: [], admins: [] };
const NO_ACCOUNTS: Accounts = { accounts: [], adminsMax: 20 };

/** A bridge whose server_state answers come from a queue (the last one repeats) and whose events can be fired. */
function fakeBridge(window: Partial<WindowState>, states: ServerState[], over: Partial<Bridge> = {}) {
  const queue = [...states];
  const listeners: Record<string, (arg?: unknown) => void> = {};
  const on = (name: string) => async (cb: (arg?: unknown) => void) => {
    listeners[name] = cb;
    return () => delete listeners[name];
  };
  const bridge = {
    appState: vi.fn(async (): Promise<WindowState> => ({ lang: 'en', language: 'system', appVersion: '0.2.0', screen: 'chooseRole', ...window })),
    setLanguage: vi.fn(async (language: LangPref): Promise<WindowState> => ({
      lang: language === 'vi' ? 'vi' : 'en',
      language,
      appVersion: '0.2.0',
      screen: 'server',
    })),
    chooseRole: vi.fn(async () => {}),
    serverState: vi.fn(async () => (queue.length > 1 ? queue.shift() : queue[0]) as ServerState),
    startServerAgain: vi.fn(async () => {}),
    serverData: vi.fn(async () => DATA),
    updateState: vi.fn(async () => UPDATE),
    checkForUpdate: vi.fn(async () => null),
    downloadUpdate: vi.fn(async () => '0.3.0'),
    installUpdate: vi.fn(async () => ({ outcome: 'upToDate' as const })),
    installUpdateOnQuit: vi.fn(async () => {}),
    restoreBackup: vi.fn(async () => ({ keys: 'readable' as const, before: 'hub-before.dump' })),
    backupSettings: vi.fn(async () => BACKUP_SETTINGS),
    dockerChoice: vi.fn(async () => NO_DOCKER),
    chooseBackupFolder: vi.fn(async () => null),
    clearBackupFolder: vi.fn(async () => {}),
    deleteServerData: vi.fn(async () => {}),
    shareState: vi.fn(async () => SHARE_OFF),
    shareOn: vi.fn(async () => {}),
    shareOff: vi.fn(async () => {}),
    shareQr: vi.fn(async () => ['101', '010', '101']),
    shareSignOut: vi.fn(async () => {}),
    integrationsState: vi.fn(async () => NO_INTEGRATIONS),
    saveIntegrations: vi.fn(async () => ({ issues: [] })),
    serverAccounts: vi.fn(async () => NO_ACCOUNTS),
    checkLlmKey: vi.fn(async (): Promise<KeyCheck> => ({ ok: true })),
    importEnvFile: vi.fn(async (): Promise<EnvImport | null> => null),
    openResetLink: vi.fn(async () => {}),
    stopServer: vi.fn(async () => {}),
    restartServer: vi.fn(async () => {}),
    restartService: vi.fn(async () => {}),
    serverLogs: vi.fn(async () => []),
    agentLogs: vi.fn(async () => []),
    saveServerDiagnostics: vi.fn(async () => ({ missing: [] })),
    saveAgentDiagnostics: vi.fn(async () => ({ missing: [] })),
    revealDiagnostics: vi.fn(async () => {}),
    openLogsFolder: vi.fn(async () => {}),
    openAgentWindow: vi.fn(async () => {}),
    serverPrefs: vi.fn(async () => PREFS),
    saveServerPrefs: vi.fn(async (prefs: ServerPrefs) => prefs),
    usageStats: vi.fn(async () => true),
    setUsageStats: vi.fn(async (on: boolean) => on),
    wizardState: vi.fn(async () => WIZARD),
    fitMemberWindow: vi.fn(async () => {}),
    openLink: vi.fn(async () => true),
    onServerProgress: on('server-progress'),
    onServerChanged: on('server-changed'),
    onShown: on('wizard-shown'),
    onLanguageChanged: on('language-changed'),
    onInstallLog: on('install-log'),
    appUpdateState: vi.fn(async (): Promise<AppUpdateState> => APP_UPDATE),
    appUpdateCheck: vi.fn(async () => null),
    appUpdateInstall: vi.fn(async () => {}),
    appUpdateTakeOpen: vi.fn(async () => false),
    onAppUpdate: on('app-update'),
    onAppUpdateOpen: on('app-update-open'),
    onLoginUrl: on('login-url'),
    close: vi.fn(async () => {}),
    ...over,
  } as unknown as Bridge;
  return { bridge, fire: (name: string, arg?: unknown) => listeners[name]?.(arg) };
}

/** Picks a language from the sidebar's foot, as a mouse does: the list opens, then an item is pressed. */
async function pickLanguage(nav: HTMLElement, name: string) {
  fireEvent.click(within(nav).getByRole('combobox', { name: en.control.foot.language }));
  const option = await screen.findByRole('option', { name });
  fireEvent.pointerDown(option, { pointerType: 'mouse' });
  fireEvent.mouseDown(option);
  fireEvent.pointerUp(option, { pointerType: 'mouse' });
  fireEvent.mouseUp(option);
  fireEvent.click(option);
}

/**
 * Clicks the error's copy button within `scope` and checks what went to the clipboard: the code and the
 * raw detail that the message itself never shows.
 */
async function copiesDetails(scope: Pick<typeof screen, 'getByRole'>, code: string | null, detail: string, label = en.actions.copyDetails) {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  fireEvent.click(scope.getByRole('button', { name: label }));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  const copied = String(writeText.mock.calls[0]![0]);
  if (code) expect(copied).toContain(code);
  expect(copied).toContain(detail);
}

/** Opens one of the server window's tabs from the sidebar; its mark may follow the name. */
async function openTab(tab: keyof typeof en.control.nav) {
  // The service keys sit in the folded advanced group.
  if (tab === 'env' && !screen.queryByRole('button', { name: new RegExp(`^${en.control.nav.env}`) })) {
    fireEvent.click(await screen.findByRole('button', { name: en.control.navGroups.advanced }));
  }
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${en.control.nav[tab]}`) }));
}

describe('choosing what this computer is for', () => {
  it('asks a new computer, then shows the server getting ready', async () => {
    const { bridge } = fakeBridge({}, [server({ starting: true }, { phase: 'stopped', postgres: 'stopped', hub: 'stopped', web: 'stopped', url: null })]);
    render(<Root bridge={bridge} />);
    expect(await screen.findByText(en.role.title)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.role.serverButton }));
    expect(bridge.chooseRole).toHaveBeenCalledWith('server');
    expect(await screen.findByText(en.server.startingTitle, { selector: 'h2' })).toBeTruthy();
    // A start that has not reported a step yet shows no Start button.
    expect(screen.queryByRole('button', { name: en.server.start })).toBeNull();
  });

  it('says that install statistics are sent, and where to read what', async () => {
    const { bridge } = fakeBridge({}, [RUNNING]);
    const { unmount } = render(<Root bridge={bridge} />);
    expect(await screen.findByText(en.usage.notice)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.usage.noticeLink }));
    expect(bridge.openLink).toHaveBeenCalledWith({ guide: 'usageStats' });
    unmount();
    const { bridge: vi_ } = fakeBridge({ lang: 'vi' }, [RUNNING]);
    render(<Root bridge={vi_} />);
    expect(await screen.findByText(viStrings.usage.notice)).toBeTruthy();
  });

  it('opens the member wizard for a member', async () => {
    const { bridge } = fakeBridge({}, [RUNNING]);
    render(<Root bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.role.memberButton }));
    await waitFor(() => expect(bridge.wizardState).toHaveBeenCalled());
    expect(bridge.chooseRole).toHaveBeenCalledWith('member');
    expect(bridge.serverState).not.toHaveBeenCalled();
  });

  it('stays on the question with one message when the server cannot run here', async () => {
    const refused: UiError = { code: 'NO_PAYLOAD', key: 'serverNoPayload', action: 'copyDetails', detail: 'no server for this computer' };
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { bridge } = fakeBridge({}, [RUNNING], { chooseRole: vi.fn(async () => Promise.reject(refused)) });
    render(<Root bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.role.serverButton }));
    expect(await screen.findByText(en.errors.serverNoPayload)).toBeTruthy();
    expect(screen.getByRole('button', { name: en.role.serverButton }).hasAttribute('disabled')).toBe(false);
    // What went wrong goes to whoever helps, with the app's version; the raw words stay folded.
    expect(screen.queryByText(/no server for this computer/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.actions.copyDetails }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = String(writeText.mock.calls[0]![0]);
    expect(copied).toContain('NO_PAYLOAD');
    expect(copied).toContain('no server for this computer');
    expect(copied).toContain('Gomfeed 0.2.0');
    expect(bridge.openLink).not.toHaveBeenCalled();
  });

  it('goes straight to the screen of a role chosen before', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    expect(await screen.findByText(en.server.runningTitle)).toBeTruthy();
    expect(screen.queryByText(en.role.title)).toBeNull();
  });
});

describe("the server's computer's window for its own agent", () => {
  afterEach(cleanup);

  it("shows the member's view of the agent, not the server", async () => {
    const memberState = vi.fn(async (): Promise<MemberState> => ({
      tray: 'running',
      loggedIn: true,
      account: { workspaceName: 'Shop A', workspaceId: 'ws-a', hubUrl: 'http://127.0.0.1:51234', ownerName: 'Lan', agentId: 'agent-1' },
      profiles: [{ name: 'default', chromeProfile: true, networks: ['Facebook'], windowOpen: true }],
      autostart: true,
      server: true,
      running: true,
      engineVersion: '0.1.10',
      appVersion: '0.2.0',
      logsDir: '/Users/me/Library/Logs/gomfeed',
      error: null,
    }));
    const { bridge } = fakeBridge({ screen: 'agent' }, [RUNNING], {
      wizardState: vi.fn(async () => ({ ...WIZARD, step: 'done' as const, profile: 'Default', running: true })),
      memberState,
    });
    render(<Root bridge={bridge} />);
    expect(await screen.findByRole('heading', { level: 1, name: en.member.head.status.title })).toBeTruthy();
    expect(await screen.findByText(en.member.status.lines.running)).toBeTruthy();
    expect(bridge.serverState).not.toHaveBeenCalled();
    expect(screen.queryByText(en.server.runningTitle)).toBeNull();
  });

  it('takes the language chosen in the other window', async () => {
    const { bridge, fire } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    expect(await screen.findByText(en.server.runningTitle)).toBeTruthy();
    vi.mocked(bridge.appState).mockResolvedValue({ lang: 'vi', language: 'vi', appVersion: '0.2.0', screen: 'server' });
    act(() => fire('language-changed'));
    expect(await screen.findByText(viStrings.server.runningTitle)).toBeTruthy();
  });
});

describe('the server on this computer', () => {
  it('shows the download in megabytes, then each step in plain words', async () => {
    const { bridge, fire } = fakeBridge({ screen: 'server' }, [server({ starting: true, step: null }, { phase: 'starting' })]);
    render(<Root bridge={bridge} />);
    await screen.findByText(en.server.startingBody);
    act(() => fire('server-progress', { step: 'download', got: 70_400_000, total: 140_000_000 }));
    expect(screen.getByText(fill(en.server.steps.download, { got: 70, total: 140 }))).toBeTruthy();
    act(() => fire('server-progress', { step: 'migrate' }));
    expect(screen.getByText(en.server.steps.migrate)).toBeTruthy();
  });

  it('shows each part, the address and the data once running, and opens Gomfeed', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    await screen.findByText(en.server.runningTitle);
    // The parts are a technical view: folded until asked for.
    expect(screen.queryByRole('table')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.server.status.partsShow }));
    const parts = within(screen.getByRole('table'));
    for (const name of Object.values(en.server.services)) expect(parts.getByText(name)).toBeTruthy();
    expect(within(screen.getByRole('main')).getAllByText(en.server.health.up)).toHaveLength(3);
    // Each part's memory as the app measured it, and no port; the agent has none while it is not running.
    const web = within(parts.getByText(en.server.services.web).closest('tr')!);
    expect(web.queryByText('51234')).toBeNull();
    expect(web.getByText('212 MB')).toBeTruthy();
    expect(within(parts.getByText(en.server.services.agent).closest('tr')!).getAllByText('—')).toHaveLength(1);
    expect(screen.getByText('http://127.0.0.1:51234')).toBeTruthy();
    expect(screen.getByText(fill(en.server.status.uptime, { time: '3 h 12 min' }))).toBeTruthy();
    expect(screen.getByText('1.2 GB')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.server.open }));
    expect(bridge.openLink).toHaveBeenCalledWith('hub');
  });

  it('turns a failure into one message whose button starts the server again', async () => {
    const failed = server(
      { error: { code: 'POSTGRES_START', key: 'serverDatabase', action: 'retry', detail: 'pg_ctl: could not start server' } },
      { phase: 'failed', postgres: 'down', hub: 'stopped', web: 'stopped', url: null },
    );
    const { bridge } = fakeBridge({ screen: 'server' }, [failed, RUNNING]);
    render(<Root bridge={bridge} />);
    expect(await screen.findByText(en.errors.serverDatabase)).toBeTruthy();
    // The raw words stay folded; the part that is down shows in the parts.
    expect(screen.queryByText(/pg_ctl/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.server.status.partsShow }));
    expect(screen.getByText(en.server.health.down)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.server.open })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.actions.retry }));
    expect(bridge.startServerAgain).toHaveBeenCalled();
    expect(await screen.findByText(en.server.runningTitle)).toBeTruthy();
  });

  it('offers Start once the server has stopped', async () => {
    const stopped = server({}, { phase: 'stopped', postgres: 'stopped', hub: 'stopped', web: 'stopped', url: null });
    const { bridge, fire } = fakeBridge({ screen: 'server' }, [stopped, RUNNING]);
    render(<Root bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.server.start }));
    expect(bridge.startServerAgain).toHaveBeenCalled();
    act(() => fire('server-changed'));
    expect(await screen.findByText(en.server.runningTitle)).toBeTruthy();
  });

  it('drops a failed read once the next one answers', async () => {
    const lost: UiError = { code: 'INTERNAL', key: 'spawnFailed', action: 'copyDetails', detail: 'the app did not answer' };
    let calls = 0;
    const { bridge, fire } = fakeBridge({ screen: 'server' }, [RUNNING], {
      serverState: vi.fn(async () => (++calls === 1 ? Promise.reject(lost) : RUNNING)),
    });
    render(<Root bridge={bridge} />);
    expect(await screen.findByText(en.errors.spawnFailed)).toBeTruthy();
    act(() => fire('server-changed'));
    expect(await screen.findByText(en.server.runningTitle)).toBeTruthy();
    expect(screen.queryByText(en.errors.spawnFailed)).toBeNull();
  });

  it('reads nothing while the window is hidden, and again once shown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      const { bridge, fire } = fakeBridge({ screen: 'server' }, [RUNNING]);
      render(<Root bridge={bridge} />);
      await screen.findByText(en.server.runningTitle);
      const before = vi.mocked(bridge.serverState).mock.calls.length;
      await act(async () => vi.advanceTimersByTime(SERVER_POLL_MS * 3));
      expect(vi.mocked(bridge.serverState).mock.calls.length).toBe(before);
      hidden.mockReturnValue(false);
      act(() => fire('wizard-shown'));
      await waitFor(() => expect(vi.mocked(bridge.serverState).mock.calls.length).toBe(before + 1));
      await act(async () => vi.advanceTimersByTime(SERVER_POLL_MS));
      await waitFor(() => expect(vi.mocked(bridge.serverState).mock.calls.length).toBe(before + 2));
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });

  it('moves between the tabs from the sidebar, with the keys and the page marked', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [server({ sharing: true })]);
    render(<Root bridge={bridge} />);
    await screen.findByText(en.server.runningTitle);
    const nav = screen.getByRole('navigation', { name: en.control.navLabel });
    const status = within(nav).getByRole('button', { name: en.control.nav.status });
    expect(status.getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('button', { name: `${en.control.nav.share} ${en.control.badge.on}` })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: en.control.head.status.title })).toBeTruthy();
    status.focus();
    fireEvent.keyDown(status, { key: 'ArrowDown' });
    const accounts = within(nav).getByRole('button', { name: en.control.nav.accounts });
    expect(document.activeElement).toBe(accounts);
    // The service keys are folded away under Advanced until asked for.
    expect(within(nav).queryByRole('button', { name: en.control.nav.env })).toBeNull();
    const advanced = within(nav).getByRole('button', { name: en.control.navGroups.advanced });
    expect(advanced.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(advanced);
    expect(advanced.getAttribute('aria-expanded')).toBe('true');
    const env = within(nav).getByRole('button', { name: en.control.nav.env });
    fireEvent.click(env);
    expect(env.getAttribute('aria-current')).toBe('page');
    expect(status.getAttribute('aria-current')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: en.control.head.env.title })).toBeTruthy();
    expect(await screen.findByText(en.server.integrations.llm.title)).toBeTruthy();
    expect(screen.queryByText(en.server.services.hub)).toBeNull();
  });

  it('groups the tabs under their labels in the order the arrows walk them', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [server({})]);
    render(<Root bridge={bridge} />);
    const nav = await screen.findByRole('navigation', { name: en.control.navLabel });
    const g = en.control.navGroups;
    const n = en.control.nav;
    const order = [g.server, n.status, n.accounts, g.maintenance, n.update, n.backup, g.remote, n.share, g.advanced].map(
      (name) => within(nav).getByText(name, { selector: 'p, span, button' }),
    );
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    await openTab('accounts');
    const accounts = within(nav).getByRole('button', { name: n.accounts });
    accounts.focus();
    fireEvent.keyDown(accounts, { key: 'ArrowDown' });
    const update = within(nav).getByRole('button', { name: n.update });
    expect(document.activeElement).toBe(update);
    expect(update.getAttribute('aria-current')).toBe('page');
  });

  it('shows the chosen language at the sidebar foot, and switches the whole window to another', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [server({})]);
    render(<Root bridge={bridge} />);
    const nav = await screen.findByRole('navigation', { name: en.control.navLabel });
    const picker = within(nav).getByRole('combobox', { name: en.control.foot.language });
    expect(picker.textContent).toContain(en.control.foot.languages.system);
    await pickLanguage(nav, viStrings.control.foot.languages.vi);
    await waitFor(() => expect(bridge.setLanguage).toHaveBeenCalledWith('vi'));
    expect(await screen.findByRole('button', { name: viStrings.control.nav.status })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: viStrings.control.head.status.title })).toBeTruthy();
    expect(document.documentElement.lang).toBe('vi');
  });

  it('keeps the words as they were when the language could not be saved', async () => {
    const failure: UiError = { code: 'INTERNAL', key: 'internal', action: 'copyDetails', detail: 'disk full' };
    const { bridge } = fakeBridge({ screen: 'server' }, [server({})], {
      setLanguage: vi.fn(async () => {
        throw failure;
      }),
    });
    render(<Root bridge={bridge} />);
    const nav = await screen.findByRole('navigation', { name: en.control.navLabel });
    await pickLanguage(nav, viStrings.control.foot.languages.vi);
    await waitFor(() => expect(bridge.setLanguage).toHaveBeenCalledWith('vi'));
    expect(await screen.findByText(en.errors.internal)).toBeTruthy();
    expect(within(nav).getByRole('button', { name: en.control.nav.status })).toBeTruthy();
    expect(within(nav).getByRole('combobox', { name: en.control.foot.language }).textContent).toContain(
      en.control.foot.languages.system,
    );
  });

  it('moves the window by the strip above the sidebar and by the page head on macOS only', async () => {
    const agent = vi.spyOn(navigator, 'userAgent', 'get');
    try {
      for (const [ua, mac] of [
        ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', true],
        ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/131.0', false],
      ] as const) {
        agent.mockReturnValue(ua);
        const { bridge } = fakeBridge({ screen: 'server' }, [server({})]);
        render(<Root bridge={bridge} />);
        const nav = await screen.findByRole('navigation', { name: en.control.navLabel });
        const strip = nav.parentElement!.querySelector(':scope > [data-tauri-drag-region]');
        const head = screen.getByRole('heading', { level: 1 }).closest('header')!;
        expect(strip !== null).toBe(mac);
        expect(head.getAttribute('data-tauri-drag-region')).toBe(mac ? 'deep' : null);
        cleanup();
      }
    } finally {
      agent.mockRestore();
    }
  });

  it('marks the update tab while a newer version waits, and keeps the server running while it downloads', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [
      server({ updateAvailable: '0.3.0', task: 'download', starting: true, step: { step: 'download', got: 1, total: 2 } }),
    ]);
    render(<Root bridge={bridge} />);
    const nav = await screen.findByRole('navigation', { name: en.control.navLabel });
    expect(await within(nav).findByRole('button', { name: `${en.control.nav.update} ${en.control.badge.new}` })).toBeTruthy();
    expect(screen.getByText(en.server.runningTitle)).toBeTruthy();
    await openTab('update');
    expect(await screen.findByRole('heading', { name: /^Gomfeed/ })).toBeTruthy();
    expect(screen.queryByText(en.server.runningTitle)).toBeNull();
  });

  it("marks the update tab for a newer app too, and the tray's update item opens that tab", async () => {
    const found: AppUpdateState = { ...APP_UPDATE, available: { version: '0.1.9', notes: null, date: null } };
    // The app keeps the tray's ask until the window takes it.
    let asked = false;
    const appUpdateTakeOpen = vi.fn(async () => {
      const was = asked;
      asked = false;
      return was;
    });
    const { bridge, fire } = fakeBridge({ screen: 'server' }, [RUNNING], {
      appUpdateState: vi.fn(async () => found),
      appUpdateTakeOpen,
    });
    render(<Root bridge={bridge} />);
    const nav = await screen.findByRole('navigation', { name: en.control.navLabel });
    expect(await within(nav).findByRole('button', { name: `${en.control.nav.update} ${en.control.badge.new}` })).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.appUpdate.install })).toBeNull();
    asked = true;
    act(() => fire('app-update-open'));
    expect(await screen.findByRole('button', { name: en.appUpdate.install })).toBeTruthy();
    expect(screen.getByText(en.appUpdate.serverNote)).toBeTruthy();
  });

  it('opens the update tab when the tray asked before the window was listening', async () => {
    const found: AppUpdateState = { ...APP_UPDATE, available: { version: '0.1.9', notes: null, date: null } };
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      appUpdateState: vi.fn(async () => found),
      appUpdateTakeOpen: vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false),
    });
    render(<Root bridge={bridge} />);
    expect(await screen.findByRole('button', { name: en.appUpdate.install })).toBeTruthy();
  });

  it('writes sizes the way each language reads them', () => {
    expect(formatBytes(1_234_000_000, 'vi')).toBe('1,2 GB');
    expect(formatBytes(1_234_000_000, 'en')).toBe('1.2 GB');
    expect(formatBytes(340_400_000, 'en')).toBe('340 MB');
  });
});

describe("the server's data", () => {
  it('shows the last failed update until it is dealt with', async () => {
    const failure: UiError = { code: 'UPDATE_FAILED', key: 'serverUpdateFailed', action: 'copyDetails', detail: 'migrate: exit 1' };
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], { updateState: vi.fn(async () => ({ ...UPDATE, failure })) });
    render(<Root bridge={bridge} />);
    await openTab('update');
    expect(await screen.findByText(en.errors.serverUpdateFailed)).toBeTruthy();
    await copiesDetails(within(screen.getByRole('alert')), 'UPDATE_FAILED', 'migrate: exit 1');
    expect(bridge.openLink).not.toHaveBeenCalled();
  });

  it('shows the update in progress instead of the data', async () => {
    const updating = server({ task: 'update', updateTo: '0.3.0', step: { step: 'backup' } }, { phase: 'stopped', postgres: 'stopped', hub: 'stopped', web: 'stopped', url: null });
    const { bridge } = fakeBridge({ screen: 'server' }, [updating]);
    render(<Root bridge={bridge} />);
    await openTab('update');
    expect(await screen.findByText(fill(en.server.tasks.update, { version: '0.3.0' }), { selector: 'h2' })).toBeTruthy();
    expect(screen.getByText(en.server.taskBody)).toBeTruthy();
    expect(screen.getByText(en.server.steps.backup)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.server.start })).toBeNull();
    expect(within(screen.getByRole('main')).queryByText(en.server.backup.listTitle)).toBeNull();
  });

  it('deletes the data only with the word typed, then asks what the computer is for', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    await openTab('backup');
    fireEvent.click(await screen.findByRole('button', { name: en.server.backup.deleteButton }));
    const forever = screen.getByRole('button', { name: en.server.backup.deleteForever });
    expect(forever.hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByLabelText(fill(en.server.backup.deleteConfirm, { word: DELETE_WORD })), { target: { value: 'Gomfeed' } });
    expect(forever.hasAttribute('disabled')).toBe(false);
    fireEvent.click(forever);
    await waitFor(() => expect(bridge.deleteServerData).toHaveBeenCalledWith('Gomfeed'));
    expect(await screen.findByText(en.role.title)).toBeTruthy();
  });

  it('keeps the warning of keys that no longer read through a move to another tab and back', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      restoreBackup: vi.fn(async () => ({ keys: 'unreadable' as const, before: 'hub-before.dump' })),
    });
    render(<Root bridge={bridge} />);
    await openTab('backup');
    const restore = `${en.server.backup.restore} ${formatWhen(BACKUP_AT, 'en')}`;
    fireEvent.click(await screen.findByRole('button', { name: restore }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: en.server.backup.restore }));
    const warning = fill(en.server.backup.keysUnreadable, { before: 'hub-before.dump' });
    expect((await screen.findByRole('alert')).textContent).toContain(warning);
    await openTab('status');
    await waitFor(() => expect(screen.queryByText(warning)).toBeNull());
    await openTab('backup');
    expect((await screen.findByRole('alert')).textContent).toContain(warning);
  });
});

describe('sharing the server on the internet', () => {
  it('is not offered until the server runs', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [server({}, { phase: 'stopped' })]);
    render(<Root bridge={bridge} />);
    await openTab('share');
    await screen.findByText(en.server.stoppedTitle);
    expect(screen.queryByText(en.server.share.cardTitle)).toBeNull();
  });

  it('saves the start-up choice with the other choices of the window', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    await openTab('share');
    expect(await screen.findByText(en.server.share.cardTitle)).toBeTruthy();
    const choice = await screen.findByRole('switch', { name: en.server.share.account.shareOnStart });
    await waitFor(() => expect(choice.hasAttribute('data-disabled')).toBe(false));
    fireEvent.click(choice);
    await waitFor(() => expect(bridge.saveServerPrefs).toHaveBeenCalledWith({ ...PREFS, shareOnStart: false }));
  });
});

const I = en.server.integrations;
const A = en.server.accounts;
const SB = en.control.savebar;
const ADA = { id: '0b6f3f5e-2b1a-4c1e-9a7d-1f2e3d4c5b6a', email: 'ada@example.com', name: 'Ada', createdAt: '2026-12-01T00:00:00.000Z', workspaces: 1, admin: true };
const BO = { id: '7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f', email: 'bo@example.com', name: 'Bo', createdAt: '2026-12-02T00:00:00.000Z', workspaces: 2, admin: false };

/** The part of the window that holds one service's settings. */
const service = (title: string) => screen.getByRole('group', { name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) });
/** The bar of unsaved changes at the foot of the tab, absent while nothing changed. */
const savebar = () => screen.queryByRole('region', { name: SB.label });
/** The save button of the bar: it says whether saving restarts the server. */
const saveButton = (restarts = true) => within(savebar() as HTMLElement).getByRole('button', { name: restarts ? SB.saveRestart : SB.save });

describe('the services Gomfeed is connected to', () => {
  it('shows which keys are set, never a key, and links each to its guide', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      integrationsState: vi.fn(async (): Promise<Integrations> => ({ values: { mailFrom: 'Gomfeed <no-reply@example.com>' }, keysSet: ['youtubeKey'], admins: [] })),
    });
    render(<Root bridge={bridge} />);
    await openTab('env');
    await screen.findByText(I.llm.title);
    expect(within(service(I.youtube.title)).getByText(I.set)).toBeTruthy();
    expect(within(service(I.mail.title)).getByText(I.notSet)).toBeTruthy();
    // A key set is not in a field: it can only be replaced or removed, never copied.
    expect(within(service(I.youtube.title)).queryByLabelText(I.key, { selector: 'input' })).toBeNull();
    expect(within(service(I.youtube.title)).queryByRole('button', { name: /copy/i })).toBeNull();
    expect((within(service(I.mail.title)).getByLabelText(I.mail.from) as HTMLInputElement).value).toBe('Gomfeed <no-reply@example.com>');
    expect((within(service(I.mail.title)).getByLabelText(I.key) as HTMLInputElement).type).toBe('password');
    // The setting's variable name is kept out of the words, only as a hint on its label.
    expect(within(service(I.youtube.title)).queryByText('HUB_YOUTUBE_API_KEY')).toBeNull();
    expect(within(service(I.youtube.title)).getByTitle('HUB_YOUTUBE_API_KEY')).toBeTruthy();
    fireEvent.click(within(service(I.youtube.title)).getByRole('button', { name: I.guide }));
    expect(bridge.openLink).toHaveBeenCalledWith({ guide: 'youtube' });
    // Nothing changed, nothing to save.
    expect(savebar()).toBeNull();
  });

  it('shows a key being typed only when asked', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    await openTab('env');
    await screen.findByText(I.llm.title);
    const youtube = service(I.youtube.title);
    const field = within(youtube).getByLabelText(I.key) as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'AIzaNewKey' } });
    fireEvent.click(within(youtube).getByRole('button', { name: I.show }));
    expect(field.type).toBe('text');
    fireEvent.click(within(youtube).getByRole('button', { name: I.hide }));
    expect(field.type).toBe('password');
  });

  it('saves a new key, says Gomfeed restarts, and empties the field after', async () => {
    let saved: Integrations = NO_INTEGRATIONS;
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      integrationsState: vi.fn(async () => saved),
      saveIntegrations: vi.fn(async () => {
        saved = { ...saved, keysSet: ['youtubeKey'] };
        return { issues: [] };
      }),
    });
    render(<Root bridge={bridge} />);
    await openTab('env');
    await screen.findByText(I.llm.title);
    fireEvent.change(within(service(I.youtube.title)).getByLabelText(I.key), { target: { value: ' AIzaNewKey ' } });
    expect(within(savebar() as HTMLElement).getByText(`${fill(SB.count, { count: 1 })} ${SB.restarts}`)).toBeTruthy();
    fireEvent.click(saveButton());
    await screen.findByText(I.saved);
    expect(bridge.saveIntegrations).toHaveBeenCalledWith({ values: { youtubeKey: 'AIzaNewKey' }, clear: [] });
    expect(within(service(I.youtube.title)).getByText(I.set)).toBeTruthy();
    expect(within(service(I.youtube.title)).queryByLabelText(I.key, { selector: 'input' })).toBeNull();
    expect(savebar()).toBeNull();
  });

  it('drops the changes made when asked, saving nothing', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      integrationsState: vi.fn(async (): Promise<Integrations> => ({ values: { mailFrom: 'a@example.com' }, keysSet: [], admins: [] })),
    });
    render(<Root bridge={bridge} />);
    await openTab('env');
    await screen.findByText(I.llm.title);
    const mail = service(I.mail.title);
    fireEvent.change(within(mail).getByLabelText(I.mail.from), { target: { value: 'b@example.com' } });
    fireEvent.change(within(mail).getByLabelText(I.key), { target: { value: 're_key' } });
    expect(within(savebar() as HTMLElement).getByText(new RegExp(fill(SB.count, { count: 2 })))).toBeTruthy();
    fireEvent.click(within(savebar() as HTMLElement).getByRole('button', { name: SB.discard }));
    expect((within(mail).getByLabelText(I.mail.from) as HTMLInputElement).value).toBe('a@example.com');
    expect((within(mail).getByLabelText(I.key) as HTMLInputElement).value).toBe('');
    expect(savebar()).toBeNull();
    expect(bridge.saveIntegrations).not.toHaveBeenCalled();
  });

  it('marks the fields the check refused and saves nothing', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [server({}, { phase: 'stopped' })], {
      saveIntegrations: vi.fn(async () => ({ issues: [{ field: 'mailFrom' as const, reason: 'required' as const }] })),
    });
    render(<Root bridge={bridge} />);
    await openTab('env');
    await screen.findByText(I.llm.title);
    fireEvent.change(within(service(I.mail.title)).getByLabelText(I.key), { target: { value: 're_key' } });
    // A stopped server restarts nothing.
    expect(within(savebar() as HTMLElement).queryByText(new RegExp(SB.restarts))).toBeNull();
    fireEvent.click(saveButton(false));
    await screen.findByText(I.refused);
    const from = within(service(I.mail.title)).getByLabelText(I.mail.from);
    expect(from.getAttribute('aria-invalid')).toBe('true');
    expect(within(service(I.mail.title)).getByText(I.reasons.required)).toBeTruthy();
  });

  it('removes a key only on save, and the removal can be undone before', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      integrationsState: vi.fn(async (): Promise<Integrations> => ({ values: {}, keysSet: ['youtubeKey'], admins: [] })),
    });
    render(<Root bridge={bridge} />);
    await openTab('env');
    await screen.findByText(I.llm.title);
    const youtube = service(I.youtube.title);
    fireEvent.click(within(youtube).getByRole('button', { name: I.remove }));
    expect(within(youtube).getByText(I.removing)).toBeTruthy();
    fireEvent.click(within(youtube).getByRole('button', { name: I.undo }));
    expect(within(youtube).queryByText(I.removing)).toBeNull();
    expect(savebar()).toBeNull();
    fireEvent.click(within(youtube).getByRole('button', { name: I.remove }));
    fireEvent.click(saveButton());
    await waitFor(() => expect(bridge.saveIntegrations).toHaveBeenCalledWith({ values: {}, clear: ['youtubeKey'] }));
  });

  it('asks Anthropic for no address, and turning the AI off removes all of its settings', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      integrationsState: vi.fn(
        async (): Promise<Integrations> => ({ values: { llmKind: 'ollama', llmBaseUrl: 'http://127.0.0.1:11434', llmModelClassify: 'qwen3' }, keysSet: ['llmKey'], admins: [] }),
      ),
    });
    render(<Root bridge={bridge} />);
    await openTab('env');
    await screen.findByText(I.llm.title);
    const llm = service(I.llm.title);
    expect(within(llm).getByLabelText(I.llm.baseUrl)).toBeTruthy();
    fireEvent.change(within(llm).getByLabelText(I.llm.kind), { target: { value: 'anthropic' } });
    expect(within(llm).queryByLabelText(I.llm.baseUrl)).toBeNull();
    fireEvent.change(within(llm).getByLabelText(I.llm.kind), { target: { value: '' } });
    expect(within(llm).queryByLabelText(I.llm.modelClassify)).toBeNull();
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(bridge.saveIntegrations).toHaveBeenCalledWith({ values: { llmKind: '', llmBaseUrl: '', llmModelClassify: '' }, clear: ['llmKey'] }),
    );
  });

  it('gives Firecrawl and Serper a card each', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    await openTab('env');
    await screen.findByText(I.llm.title);
    expect(within(service(I.firecrawl.title)).getByLabelText(I.key)).toBeTruthy();
    expect(within(service(I.serper.title)).getByLabelText(I.key)).toBeTruthy();
  });

  it('keeps the settings typed when Gomfeed came back with the old ones, not the key', async () => {
    const undone: UiError = { code: 'INTEGRATIONS_UNDONE', key: 'serverIntegrationsUndone', action: 'copyDetails', detail: '' };
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      saveIntegrations: vi.fn(async () => {
        throw undone;
      }),
    });
    render(<Root bridge={bridge} />);
    await openTab('env');
    await screen.findByText(I.llm.title);
    const mail = service(I.mail.title);
    fireEvent.change(within(mail).getByLabelText(I.key), { target: { value: 're_key' } });
    fireEvent.change(within(mail).getByLabelText(I.mail.from), { target: { value: 'a@example.com' } });
    fireEvent.click(saveButton());
    expect(await screen.findByText(en.errors.serverIntegrationsUndone)).toBeTruthy();
    expect((within(mail).getByLabelText(I.mail.from) as HTMLInputElement).value).toBe('a@example.com');
    expect((within(mail).getByLabelText(I.key) as HTMLInputElement).value).toBe('');
  });

  it('can still be set while the server is stopped, not while it starts', async () => {
    const stopped = fakeBridge({ screen: 'server' }, [server({}, { phase: 'stopped' })]);
    render(<Root bridge={stopped.bridge} />);
    await openTab('env');
    expect(await screen.findByText(I.llm.title)).toBeTruthy();
    cleanup();
    const starting = fakeBridge({ screen: 'server' }, [server({ starting: true }, { phase: 'stopped' })]);
    render(<Root bridge={starting.bridge} />);
    await openTab('env');
    await screen.findByText(en.server.startingTitle, { selector: 'h2' });
    expect(screen.queryByText(I.llm.title)).toBeNull();
  });

  it('changes nothing it was not asked to', () => {
    const saved: Integrations = { values: { llmKind: 'anthropic', llmModelClassify: 'claude' }, keysSet: ['llmKey', 'youtubeKey'], admins: [] };
    expect(changeOf(saved, { ...saved.values }, {}, [])).toEqual({ values: {}, clear: [] });
    expect(changeOf(saved, { ...saved.values, llmModelDraft: ' big ' }, { serperKey: 'k' }, [])).toEqual({
      values: { llmModelDraft: 'big', serperKey: 'k' },
      clear: [],
    });
  });
});

describe("checking the AI's key", () => {
  const OLLAMA: Integrations = { values: { llmKind: 'ollama', llmBaseUrl: 'http://127.0.0.1:11434', llmModelClassify: 'qwen3' }, keysSet: [], admins: [] };

  async function checkWith(answer: KeyCheck, type?: { key: string; youtube: string }) {
    const checkLlmKey = vi.fn(async () => answer);
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], { integrationsState: vi.fn(async () => OLLAMA), checkLlmKey });
    render(<Root bridge={bridge} />);
    await openTab('env');
    await screen.findByText(I.llm.title);
    if (type) {
      fireEvent.change(within(service(I.llm.title)).getByLabelText(I.key), { target: { value: type.key } });
      fireEvent.change(within(service(I.youtube.title)).getByLabelText(I.key), { target: { value: type.youtube } });
    }
    fireEvent.click(within(service(I.llm.title)).getByRole('button', { name: I.check.button }));
    return { bridge, checkLlmKey };
  }

  it('says a key that works, sending the AI settings typed and nothing else', async () => {
    const { bridge, checkLlmKey } = await checkWith({ ok: true }, { key: 'sk-typed', youtube: 'AIzaOther' });
    expect(await within(service(I.llm.title)).findByText(I.check.ok)).toBeTruthy();
    expect(checkLlmKey).toHaveBeenCalledWith({ values: { llmKey: 'sk-typed' }, clear: [] });
    // Checking saves nothing.
    expect(bridge.saveIntegrations).not.toHaveBeenCalled();
  });

  it.each(['AUTH', 'UNREACHABLE', 'TIMEOUT', 'BLOCKED', 'CONFIG', 'FAILED'] as const)('says what went wrong when the hub answers %s', async (code) => {
    await checkWith({ ok: false, code });
    expect(await within(service(I.llm.title)).findByText(I.check.codes[code])).toBeTruthy();
    expect(within(service(I.llm.title)).queryByText(I.check.ok)).toBeNull();
  });

  it('forgets the answer once an AI setting changes', async () => {
    await checkWith({ ok: false, code: 'AUTH' });
    const llm = service(I.llm.title);
    await within(llm).findByText(I.check.codes.AUTH);
    fireEvent.change(within(llm).getByLabelText(I.key), { target: { value: 'sk-new' } });
    expect(within(llm).queryByText(I.check.codes.AUTH)).toBeNull();
  });

  it('is not offered while the AI is off', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    await openTab('env');
    await screen.findByText(I.llm.title);
    expect((within(service(I.llm.title)).getByRole('button', { name: I.check.button }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('importing a .env file', () => {
  it('fills the settings in without saving and names what it left out', async () => {
    const importEnvFile = vi.fn(
      async (): Promise<EnvImport> => ({
        values: { youtubeKey: 'AIzaFromFile', mailFrom: 'Gomfeed <a@example.com>', llmKind: 'anthropic', llmModelClassify: 'claude' },
        skipped: ['DATABASE_URL', 'HUB_SYSTEM_ADMINS'],
      }),
    );
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], { importEnvFile });
    render(<Root bridge={bridge} />);
    await openTab('env');
    await screen.findByText(I.llm.title);
    fireEvent.click(screen.getByRole('button', { name: I.import.button }));
    expect(await screen.findByText(`${fill(I.import.got, { count: 4 })} ${fill(I.import.skipped, { count: 2 })}`)).toBeTruthy();
    expect((within(service(I.mail.title)).getByLabelText(I.mail.from) as HTMLInputElement).value).toBe('Gomfeed <a@example.com>');
    expect((within(service(I.youtube.title)).getByLabelText(I.key) as HTMLInputElement).value).toBe('AIzaFromFile');
    expect((within(service(I.llm.title)).getByLabelText(I.llm.modelClassify) as HTMLInputElement).value).toBe('claude');
    expect(within(savebar() as HTMLElement).getByText(new RegExp(fill(SB.count, { count: 4 })))).toBeTruthy();
    expect(bridge.saveIntegrations).not.toHaveBeenCalled();
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(bridge.saveIntegrations).toHaveBeenCalledWith({
        values: { mailFrom: 'Gomfeed <a@example.com>', llmKind: 'anthropic', llmModelClassify: 'claude', youtubeKey: 'AIzaFromFile' },
        clear: [],
      }),
    );
  });

  it('changes nothing when no file is chosen, and says when a file held nothing it knows', async () => {
    const importEnvFile = vi.fn<() => Promise<EnvImport | null>>(async () => null);
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], { importEnvFile });
    render(<Root bridge={bridge} />);
    await openTab('env');
    await screen.findByText(I.llm.title);
    fireEvent.click(screen.getByRole('button', { name: I.import.button }));
    await waitFor(() => expect(importEnvFile).toHaveBeenCalled());
    expect(savebar()).toBeNull();
    importEnvFile.mockResolvedValueOnce({ values: {}, skipped: [] });
    fireEvent.click(screen.getByRole('button', { name: I.import.button }));
    expect(await screen.findByText(I.import.none)).toBeTruthy();
    expect(savebar()).toBeNull();
  });

  it('says why a file could not be read', async () => {
    const unreadable: UiError = { code: 'ENV_FILE', key: 'serverEnvFile', action: 'retry', detail: '' };
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], { importEnvFile: vi.fn(async () => Promise.reject(unreadable)) });
    render(<Root bridge={bridge} />);
    await openTab('env');
    await screen.findByText(I.llm.title);
    fireEvent.click(screen.getByRole('button', { name: I.import.button }));
    expect(await screen.findByText(en.errors.serverEnvFile)).toBeTruthy();
    expect(bridge.saveIntegrations).not.toHaveBeenCalled();
  });
});

describe('integrations that cannot be read', () => {
  it('says so where the settings would be, with what went wrong to copy', async () => {
    const unreadable: UiError = { code: 'INTEGRATIONS', key: 'serverIntegrationsFile', action: 'copyDetails', detail: 'line 3, column 5' };
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      integrationsState: vi.fn(async () => Promise.reject(unreadable)),
    });
    render(<Root bridge={bridge} />);
    await openTab('env');
    expect(await screen.findByText(en.errors.serverIntegrationsFile)).toBeTruthy();
    expect(screen.queryByRole('group', { name: new RegExp(`^${I.llm.title}`) })).toBeNull();
    await copiesDetails(screen, 'INTEGRATIONS', 'line 3, column 5');
  });
});

describe('the accounts on this server', () => {
  /** The table row of one account. */
  const accountRow = async (email: string) => (await screen.findByText(email)).closest('tr') as HTMLElement;
  const adminBox = (row: HTMLElement) => within(row).getByRole('checkbox', { name: A.admin });

  it('lists the accounts and saves the administrators chosen', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      serverAccounts: vi.fn(async (): Promise<Accounts> => ({ accounts: [ADA, BO], adminsMax: 20 })),
    });
    render(<Root bridge={bridge} />);
    await openTab('accounts');
    const row = await accountRow(BO.email);
    expect(within(row).getByText(fill(A.workspaces, { count: 2 }))).toBeTruthy();
    expect(savebar()).toBeNull();
    fireEvent.click(adminBox(row));
    expect(within(savebar() as HTMLElement).getByText(`${fill(SB.count, { count: 1 })} ${SB.restarts}`)).toBeTruthy();
    fireEvent.click(saveButton());
    await waitFor(() => expect(bridge.saveIntegrations).toHaveBeenCalledWith({ admins: [ADA.id, BO.id] }));
  });

  it('drops the administrators ticked when asked', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      serverAccounts: vi.fn(async (): Promise<Accounts> => ({ accounts: [ADA, BO], adminsMax: 20 })),
    });
    render(<Root bridge={bridge} />);
    await openTab('accounts');
    const row = await accountRow(BO.email);
    fireEvent.click(adminBox(row));
    fireEvent.click(within(savebar() as HTMLElement).getByRole('button', { name: SB.discard }));
    expect(adminBox(row).getAttribute('aria-checked')).toBe('false');
    expect(savebar()).toBeNull();
    expect(bridge.saveIntegrations).not.toHaveBeenCalled();
  });

  it('keeps the administrators ticked while the server goes about its upkeep', async () => {
    const { bridge, fire } = fakeBridge({ screen: 'server' }, [RUNNING], {
      serverAccounts: vi.fn(async (): Promise<Accounts> => ({ accounts: [ADA, BO], adminsMax: 20 })),
    });
    render(<Root bridge={bridge} />);
    await openTab('accounts');
    const row = await accountRow(BO.email);
    fireEvent.click(adminBox(row));
    const reads = vi.mocked(bridge.serverAccounts).mock.calls.length;
    const states = vi.mocked(bridge.serverState).mock.calls.length;
    await act(async () => fire('server-changed'));
    await waitFor(() => expect(vi.mocked(bridge.serverState).mock.calls.length).toBeGreaterThan(states));
    // Each reading runs a hub command and is audited: the minute's upkeep reads nothing.
    expect(bridge.serverAccounts).toHaveBeenCalledTimes(reads);
    expect(adminBox(row).getAttribute('aria-checked')).toBe('true');
    expect(savebar()).toBeTruthy();
  });

  it('allows no more administrators than the server takes', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      serverAccounts: vi.fn(async (): Promise<Accounts> => ({ accounts: [ADA, BO], adminsMax: 1 })),
    });
    render(<Root bridge={bridge} />);
    await openTab('accounts');
    const row = await accountRow(BO.email);
    expect(adminBox(row).hasAttribute('data-disabled') || adminBox(row).getAttribute('aria-disabled') === 'true').toBe(true);
    expect(screen.getByText(fill(A.adminsMax, { max: 1 }))).toBeTruthy();
  });

  it('opens the password page only once asked again', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      serverAccounts: vi.fn(async (): Promise<Accounts> => ({ accounts: [ADA, BO], adminsMax: 20 })),
    });
    render(<Root bridge={bridge} />);
    await openTab('accounts');
    const row = await accountRow(BO.email);
    fireEvent.click(within(row).getByRole('button', { name: A.reset }));
    expect(bridge.openResetLink).not.toHaveBeenCalled();
    const dialog = screen.getByRole('alertdialog', { name: fill(A.resetTitle, { email: BO.email }) });
    fireEvent.click(within(dialog).getByRole('button', { name: A.resetOpen }));
    expect(await screen.findByText(fill(A.resetOpened, { email: BO.email }))).toBeTruthy();
    expect(bridge.openResetLink).toHaveBeenCalledWith(BO.id);
  });

  it('says how to make the first account, and is not offered until the server runs', async () => {
    const running = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={running.bridge} />);
    await openTab('accounts');
    expect(await screen.findByText(A.none)).toBeTruthy();
    cleanup();
    const stopped = fakeBridge({ screen: 'server' }, [server({}, { phase: 'stopped' })]);
    render(<Root bridge={stopped.bridge} />);
    await openTab('accounts');
    await screen.findByText(en.server.stoppedTitle);
    expect(screen.queryByText(A.none)).toBeNull();
    expect(stopped.bridge.serverAccounts).not.toHaveBeenCalled();
  });
});

describe('the status tab', () => {
  const ST = en.server.status;
  const STOPPED = server({ uptimeSecs: null }, { phase: 'stopped', postgres: 'stopped', hub: 'stopped', web: 'stopped', url: null });
  const LINES: LogLine[] = [
    { at: Date.UTC(2026, 11, 10, 9, 42, 8), source: 'web', level: 'info', text: 'Ready on http://127.0.0.1:51234' },
    { at: Date.UTC(2026, 11, 10, 9, 45, 2), source: 'hub', level: 'warn', text: 'source answered slowly' },
    { at: Date.UTC(2026, 11, 10, 9, 46, 17), source: 'postgres', level: 'error', text: 'FATAL: password authentication failed' },
  ];
  const ORDER: LogLevel[] = ['info', 'warn', 'error'];
  /** Logs the way the app answers: the lines at `level` or worse, from one source or all. */
  const serverLogs = vi.fn(async (source: LogSource | null, level: LogLevel) =>
    LINES.filter((l) => (source === null || l.source === source) && ORDER.indexOf(l.level) >= ORDER.indexOf(level)),
  );
  /** Unfolds the table of the server's parts, which starts folded. */
  const openParts = async () => fireEvent.click(await screen.findByRole('button', { name: ST.partsShow }));

  it('stops the server only once asked again, then offers Start', async () => {
    const { bridge, fire } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: ST.stop }));
    const ask = await screen.findByRole('alertdialog', { name: ST.stopTitle });
    expect(within(ask).getByText(ST.stopBody)).toBeTruthy();
    fireEvent.click(within(ask).getByRole('button', { name: en.server.cancel }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(bridge.stopServer).not.toHaveBeenCalled();

    vi.mocked(bridge.serverState).mockResolvedValue(STOPPED);
    fireEvent.click(screen.getByRole('button', { name: ST.stop }));
    fireEvent.click(within(await screen.findByRole('alertdialog', { name: ST.stopTitle })).getByRole('button', { name: ST.stop }));
    await waitFor(() => expect(bridge.stopServer).toHaveBeenCalledTimes(1));
    act(() => fire('server-changed'));
    expect(await screen.findByText(en.server.stoppedTitle)).toBeTruthy();
    expect(screen.queryByRole('button', { name: ST.stop })).toBeNull();
    // Nothing of a stopped part can be restarted; its logs still can be read.
    await openParts();
    const parts = within(screen.getByRole('table'));
    expect((parts.getByRole('button', { name: fill(ST.restartPart, { name: 'Gomfeed website' }) }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: en.server.start }));
    expect(bridge.startServerAgain).toHaveBeenCalled();
  });

  it('restarts the whole server once asked again', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: ST.restart }));
    const ask = await screen.findByRole('alertdialog', { name: ST.restartTitle });
    fireEvent.click(within(ask).getByRole('button', { name: ST.restart }));
    await waitFor(() => expect(bridge.restartServer).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(ST.restarted)).toBeTruthy();
  });

  it('says the other parts restart with the data, and restarts one part', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    await openParts();
    fireEvent.click(await screen.findByRole('button', { name: fill(ST.restartPart, { name: 'data' }) }));
    const ask = await screen.findByRole('alertdialog', { name: fill(ST.restartPartTitle, { name: 'data' }) });
    expect(within(ask).getByText(ST.restartPostgresBody)).toBeTruthy();
    fireEvent.click(within(ask).getByRole('button', { name: en.server.cancel }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(bridge.restartService).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: fill(ST.restartPart, { name: 'Gomfeed website' }) }));
    const web = await screen.findByRole('alertdialog', { name: fill(ST.restartPartTitle, { name: 'Gomfeed website' }) });
    expect(within(web).queryByText(ST.restartPostgresBody)).toBeNull();
    fireEvent.click(within(web).getByRole('button', { name: ST.restart }));
    await waitFor(() => expect(bridge.restartService).toHaveBeenCalledWith('web'));
    expect(await screen.findByText(fill(ST.restartedPart, { name: en.server.services.web }))).toBeTruthy();
  });

  it('says why a restart was refused', async () => {
    const busy: UiError = { code: 'BUSY', key: 'busy', action: 'retry', detail: 'a backup runs' };
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], { restartService: vi.fn(async () => Promise.reject(busy)) });
    render(<Root bridge={bridge} />);
    await openParts();
    fireEvent.click(await screen.findByRole('button', { name: fill(ST.restartPart, { name: 'collector and AI' }) }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: ST.restart }));
    expect(await screen.findByText(en.errors.busy)).toBeTruthy();
    expect(bridge.restartService).toHaveBeenCalledWith('hub');
  });

  it('keeps the logs folded and unread until asked for, naming each part in plain words', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], { serverLogs: vi.fn(serverLogs) });
    render(<Root bridge={bridge} />);
    const card = await screen.findByRole('region', { name: ST.logsTitle });
    expect(within(card).queryByRole('log')).toBeNull();
    // A few polls go by and still nothing is read.
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(bridge.serverLogs).not.toHaveBeenCalled();
    fireEvent.click(within(card).getByRole('button', { name: en.app.showLog }));
    const log = await within(card).findByRole('log', { name: ST.logsLabel });
    const slow = await within(log).findByText(/answered slowly/);
    expect(slow.textContent).toContain(`[${ST.sources.hub}]`);
    expect(log.textContent).not.toMatch(/\[(hub|postgres|web)\]/);
    // What is shown can be copied for whoever helps.
    await copiesDetails(within(card), null, 'password authentication failed', ST.logsCopy);
    fireEvent.click(within(card).getByRole('button', { name: en.app.hideLog }));
    await waitFor(() => expect(within(card).queryByRole('log')).toBeNull());
  });

  describe('the diagnostic bundle', () => {
    const B = ST.logsBundle;
    /** The log card's own part: its button is there while the lines stay folded. */
    const card = async () => within(await screen.findByRole('region', { name: ST.logsTitle }));

    it('is saved once at a time, then shown in its folder', async () => {
      let done: (saved: SavedDiagnostics) => void = () => {};
      const saveServerDiagnostics = vi.fn(() => new Promise<SavedDiagnostics>((resolve) => (done = resolve)));
      const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], { saveServerDiagnostics });
      render(<Root bridge={bridge} />);
      const logs = await card();
      expect(logs.getByText(B.note)).toBeTruthy();
      expect(logs.queryByRole('button', { name: B.openFolder })).toBeNull();
      fireEvent.click(logs.getByRole('button', { name: B.save }));
      const saving = (await logs.findByRole('button', { name: B.saving })) as HTMLButtonElement;
      expect(saving.disabled).toBe(true);
      fireEvent.click(saving);
      expect(saveServerDiagnostics).toHaveBeenCalledTimes(1);
      await act(async () => done({ missing: [] }));
      expect(logs.getByText(B.saved)).toBeTruthy();
      expect((logs.getByRole('button', { name: B.save }) as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(logs.getByRole('button', { name: B.openFolder }));
      await waitFor(() => expect(bridge.revealDiagnostics).toHaveBeenCalledTimes(1));
      expect(bridge.saveAgentDiagnostics).not.toHaveBeenCalled();
    });

    it('names the parts it lacks in plain words', async () => {
      const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
        saveServerDiagnostics: vi.fn(async (): Promise<SavedDiagnostics> => ({ missing: ['accounts', 'failedReads'] })),
      });
      render(<Root bridge={bridge} />);
      const logs = await card();
      fireEvent.click(logs.getByRole('button', { name: B.save }));
      expect(await logs.findByText(fill(B.missing, { parts: `${B.parts.accounts} and ${B.parts.failedReads}` }))).toBeTruthy();
      expect(logs.getByText(B.saved)).toBeTruthy();
    });

    it('says nothing when the dialog is closed, and why when it could not be written', async () => {
      const full: UiError = { code: 'DIAGNOSTICS', key: 'diagnosticsSave', action: 'retry', detail: 'Permission denied (os error 13)' };
      const saveServerDiagnostics = vi.fn<Bridge['saveServerDiagnostics']>(async () => null);
      const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], { saveServerDiagnostics });
      render(<Root bridge={bridge} />);
      const logs = await card();
      fireEvent.click(logs.getByRole('button', { name: B.save }));
      await waitFor(() => expect((logs.getByRole('button', { name: B.save }) as HTMLButtonElement).disabled).toBe(false));
      expect(logs.queryByText(B.saved)).toBeNull();
      expect(screen.queryByText(en.errors.diagnosticsSave)).toBeNull();

      saveServerDiagnostics.mockRejectedValue(full);
      fireEvent.click(logs.getByRole('button', { name: B.save }));
      expect(await screen.findByText(en.errors.diagnosticsSave)).toBeTruthy();
      expect(logs.queryByText(B.saved)).toBeNull();
      expect((logs.getByRole('button', { name: B.save }) as HTMLButtonElement).disabled).toBe(false);
    });
  });

  it('filters the logs by level and by part, and reads them again while the tab is open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], { serverLogs });
      render(<Root bridge={bridge} />);
      fireEvent.click(within(await screen.findByRole('region', { name: ST.logsTitle })).getByRole('button', { name: en.app.showLog }));
      const log = await screen.findByRole('log', { name: ST.logsLabel });
      await within(log).findByText(/Ready on/);
      expect(within(log).getByText(/password authentication failed/)).toBeTruthy();
      expect(bridge.serverLogs).toHaveBeenLastCalledWith(null, 'info', expect.any(Number));

      const filters = screen.getByRole('group', { name: ST.filterLabel });
      fireEvent.click(within(filters).getByRole('button', { name: ST.filters.error }));
      await waitFor(() => expect(within(log).queryByText(/Ready on/)).toBeNull());
      expect(within(log).queryByText(/answered slowly/)).toBeNull();
      expect(within(log).getByText(/password authentication failed/).closest('[data-level]')?.getAttribute('data-level')).toBe('error');
      expect(within(filters).getByRole('button', { name: ST.filters.error }).getAttribute('aria-pressed')).toBe('true');

      // One part's logs, from its row; then every part again.
      await openParts();
      fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: fill(ST.viewLogs, { name: 'Gomfeed website' }) }));
      await waitFor(() => expect(bridge.serverLogs).toHaveBeenLastCalledWith('web', 'error', expect.any(Number)));
      expect(await within(log).findByText(ST.empty.error)).toBeTruthy();
      expect(screen.getByText(fill(ST.logsOnly, { name: 'Gomfeed website' }))).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: ST.logsAllParts }));
      await waitFor(() => expect(bridge.serverLogs).toHaveBeenLastCalledWith(null, 'error', expect.any(Number)));

      const before = vi.mocked(bridge.serverLogs).mock.calls.length;
      await act(async () => vi.advanceTimersByTime(SERVER_POLL_MS));
      await waitFor(() => expect(vi.mocked(bridge.serverLogs).mock.calls.length).toBe(before + 1));
      // Another tab reads no logs.
      await openTab('env');
      const away = vi.mocked(bridge.serverLogs).mock.calls.length;
      await act(async () => vi.advanceTimersByTime(SERVER_POLL_MS * 2));
      expect(vi.mocked(bridge.serverLogs).mock.calls.length).toBe(away);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens the agent's own window from the notice and from the agent row, and stays on the server", async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    expect(await screen.findByText(ST.agentNotice)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ST.agentConnect }));
    await waitFor(() => expect(bridge.openAgentWindow).toHaveBeenCalledTimes(1));
    expect(screen.getByText(en.server.runningTitle)).toBeTruthy();

    await openParts();
    const agent = within(within(screen.getByRole('table')).getByText(en.server.services.agent).closest('tr')!);
    expect(agent.getByText(ST.agentWaiting)).toBeTruthy();
    fireEvent.click(agent.getByRole('button', { name: ST.openAgent }));
    await waitFor(() => expect(bridge.openAgentWindow).toHaveBeenCalledTimes(2));
    expect(screen.getByText(en.server.runningTitle)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.app.back })).toBeNull();
  });

  it('shows a connected agent running with its memory, and no notice', async () => {
    const running = server({
      services: RUNNING.services.map((x) => (x.name === 'agent' ? { ...x, memBytes: 38_000_000 } : x)),
    });
    const { bridge } = fakeBridge({ screen: 'server' }, [running], {
      wizardState: vi.fn(async () => ({ ...WIZARD, step: 'done' as const, profile: 'Default', running: true })),
    });
    render(<Root bridge={bridge} />);
    await openParts();
    const agent = within((await screen.findByText(en.server.services.agent)).closest('tr')!);
    expect(await agent.findByText(en.server.health.up)).toBeTruthy();
    expect(agent.getByText('38 MB')).toBeTruthy();
    expect(screen.queryByText(ST.agentNotice)).toBeNull();
  });

  it('shows the storage and saves each startup switch', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    expect(await screen.findByText('934 MB')).toBeTruthy();
    expect(screen.getByText(fill(ST.legendBackups, { count: 7 }))).toBeTruthy();
    expect(screen.getByText('118 GB')).toBeTruthy();
    expect(screen.getByText(RUNNING.dataDir!)).toBeTruthy();

    const login = await screen.findByRole('switch', { name: ST.openAtLogin });
    await waitFor(() => expect(login.getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(login);
    await waitFor(() => expect(bridge.saveServerPrefs).toHaveBeenCalledWith({ ...PREFS, openAtLogin: false }));
    await waitFor(() => expect(login.getAttribute('aria-checked')).toBe('false'));

    fireEvent.click(screen.getByRole('switch', { name: ST.keepRunning }));
    await waitFor(() => expect(bridge.saveServerPrefs).toHaveBeenLastCalledWith({ ...PREFS, openAtLogin: false, keepRunning: false }));
  });

  it('turns the install statistics off with their own command, never with the other choices', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], { usageStats: vi.fn(async () => true) });
    render(<Root bridge={bridge} />);
    const stats = await screen.findByRole('switch', { name: en.usage.label });
    await waitFor(() => expect(stats.getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(stats);
    await waitFor(() => expect(bridge.setUsageStats).toHaveBeenCalledWith(false));
    await waitFor(() => expect(stats.getAttribute('aria-checked')).toBe('false'));
    expect(bridge.saveServerPrefs).not.toHaveBeenCalled();
  });

  it('puts a switch back and says why when the choice cannot be saved', async () => {
    const refused: UiError = { code: 'INTERNAL', key: 'internal', action: 'copyDetails', detail: 'set start at login: denied' };
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], { saveServerPrefs: vi.fn(async () => Promise.reject(refused)) });
    render(<Root bridge={bridge} />);
    const login = await screen.findByRole('switch', { name: ST.openAtLogin });
    await waitFor(() => expect(login.getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(login);
    expect(await screen.findByText(en.errors.internal)).toBeTruthy();
    await waitFor(() => expect(login.getAttribute('aria-checked')).toBe('true'));
  });

  it('keeps the local network off until switched on, then shows its address', async () => {
    const lan = server({ lanUrl: 'http://192.168.1.24:51234' });
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    expect(await screen.findByText(ST.lanOff)).toBeTruthy();
    const toggle = await screen.findByRole('switch', { name: ST.lanSwitch });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    vi.mocked(bridge.serverState).mockResolvedValue(lan);
    fireEvent.click(toggle);
    await waitFor(() => expect(bridge.saveServerPrefs).toHaveBeenCalledWith({ ...PREFS, lanAccess: true }));
    expect(await screen.findByText('http://192.168.1.24:51234')).toBeTruthy();
    expect(screen.queryByText(ST.lanOff)).toBeNull();
  });

  it('shows the public address while shared, and copies the local one', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { bridge } = fakeBridge({ screen: 'server' }, [server({ sharing: true, publicUrl: PUBLIC })]);
    render(<Root bridge={bridge} />);
    expect(await screen.findByText(PUBLIC)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ST.copyAddress }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('http://127.0.0.1:51234'));
    expect(await screen.findByText(ST.copied)).toBeTruthy();
  });

  it('opens the logs folder from the page head', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.server.logs }));
    expect(bridge.openLogsFolder).toHaveBeenCalled();
  });

  it('writes how long the server has run in its two largest units', () => {
    expect(formatUptime(42, ST)).toBe(ST.underMinute);
    expect(formatUptime(5 * 60 + 59, ST)).toBe('5 min');
    expect(formatUptime(3 * 3600 + 12 * 60, ST)).toBe('3 h 12 min');
    expect(formatUptime(2 * 86_400 + 5 * 3600 + 7, ST)).toBe('2 d 5 h');
  });
});
