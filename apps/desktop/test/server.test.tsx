import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../ui/i18n/en.json';
import type {
  Accounts,
  Bridge,
  EnvImport,
  Integrations,
  KeyCheck,
  LogLevel,
  LogLine,
  LogSource,
  ServerData,
  ServerPrefs,
  ServerState,
  ShareState,
  UiError,
  WindowState,
  WizardState,
} from '../ui/src/lib/bridge';
import { fill } from '../ui/src/lib/i18n';
import { Root } from '../ui/src/root';
import { formatBytes, SERVER_POLL_MS } from '../ui/src/server';
import { formatUptime } from '../ui/src/control/status-tab';
import { changeOf } from '../ui/src/control/env-tab';
import { DELETE_WORD, formatWhen } from '../ui/src/server-data';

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
    { name: 'hub-2026-12-08T02-00-00-000Z.dump', at: BACKUP_AT, bytes: 12_000_000, place: 'data' },
    { name: 'hub-2026-11-20T02-00-00-000Z.dump', at: '2026-11-20T02:00:00.000Z', bytes: 9_000_000, place: 'folder' },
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

const SHARE_OFF: ShareState = { step: 'off', url: null, hasLink: false, keyDays: null, error: null, pending: false, signedIn: false };
const PUBLIC = 'https://gomfeed.tail1234.ts.net';
const SHARE_ON: ShareState = { ...SHARE_OFF, step: 'on', url: PUBLIC };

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

const PREFS: ServerPrefs = { openAtLogin: true, keepRunning: true, lanAccess: false };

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
    appState: vi.fn(async (): Promise<WindowState> => ({ lang: 'en', appVersion: '0.2.0', screen: 'chooseRole', ...window })),
    chooseRole: vi.fn(async () => {}),
    serverState: vi.fn(async () => (queue.length > 1 ? queue.shift() : queue[0]) as ServerState),
    startServerAgain: vi.fn(async () => {}),
    serverData: vi.fn(async () => DATA),
    checkServerUpdate: vi.fn(async () => ({ outcome: 'upToDate' })),
    restoreBackup: vi.fn(async () => {}),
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
    openLogsFolder: vi.fn(async () => {}),
    serverPrefs: vi.fn(async () => PREFS),
    saveServerPrefs: vi.fn(async (prefs: ServerPrefs) => prefs),
    wizardState: vi.fn(async () => WIZARD),
    openLink: vi.fn(async () => true),
    onServerProgress: on('server-progress'),
    onServerChanged: on('server-changed'),
    onShown: on('wizard-shown'),
    onInstallLog: on('install-log'),
    onLoginUrl: on('login-url'),
    close: vi.fn(async () => {}),
    ...over,
  } as unknown as Bridge;
  return { bridge, fire: (name: string, arg?: unknown) => listeners[name]?.(arg) };
}

/** Opens one of the server window's tabs from the sidebar; its mark may follow the name. */
async function openTab(tab: keyof typeof en.control.nav) {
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

  it('opens the member wizard for a member', async () => {
    const { bridge } = fakeBridge({}, [RUNNING]);
    render(<Root bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.role.memberButton }));
    await waitFor(() => expect(bridge.wizardState).toHaveBeenCalled());
    expect(bridge.chooseRole).toHaveBeenCalledWith('member');
    expect(bridge.serverState).not.toHaveBeenCalled();
  });

  it('stays on the question with one message when the server cannot run here', async () => {
    const refused: UiError = { code: 'NO_PAYLOAD', key: 'serverNoPayload', action: 'openLogs', detail: 'no server for this computer' };
    const { bridge } = fakeBridge({}, [RUNNING], { chooseRole: vi.fn(async () => Promise.reject(refused)) });
    render(<Root bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.role.serverButton }));
    expect(await screen.findByText(en.errors.serverNoPayload)).toBeTruthy();
    expect(screen.getByRole('button', { name: en.role.serverButton }).hasAttribute('disabled')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: en.actions.openLogs }));
    expect(bridge.openLink).toHaveBeenCalledWith('logs');
  });

  it('goes straight to the screen of a role chosen before', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    expect(await screen.findByText(en.server.runningTitle)).toBeTruthy();
    expect(screen.queryByText(en.role.title)).toBeNull();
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
    const parts = within(screen.getByRole('table'));
    for (const name of Object.values(en.server.services)) expect(parts.getByText(name)).toBeTruthy();
    expect(within(screen.getByRole('main')).getAllByText(en.server.health.up)).toHaveLength(3);
    // Each part's port and memory as the app measured them; the agent has neither while it is not running.
    const web = within(parts.getByText(en.server.services.web).closest('tr')!);
    expect(web.getByText('51234')).toBeTruthy();
    expect(web.getByText('212 MB')).toBeTruthy();
    expect(within(parts.getByText(en.server.services.agent).closest('tr')!).getAllByText('—')).toHaveLength(2);
    expect(screen.getByText('http://127.0.0.1:51234')).toBeTruthy();
    expect(screen.getByText(fill(en.server.status.uptime, { time: '3 h 12 min' }))).toBeTruthy();
    expect(screen.getByText('1.2 GB')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.server.open }));
    expect(bridge.openLink).toHaveBeenCalledWith('hub');
  });

  it('sets up collecting on this computer from the running server, and comes back', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.server.status.agentConnect }));
    await waitFor(() => expect(bridge.wizardState).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole('button', { name: en.app.back }));
    expect(await screen.findByText(en.server.runningTitle)).toBeTruthy();
  });

  it('turns a failure into one message whose button starts the server again', async () => {
    const failed = server(
      { error: { code: 'POSTGRES_START', key: 'serverDatabase', action: 'retry', detail: 'pg_ctl: could not start server' } },
      { phase: 'failed', postgres: 'down', hub: 'stopped', web: 'stopped', url: null },
    );
    const { bridge } = fakeBridge({ screen: 'server' }, [failed, RUNNING]);
    render(<Root bridge={bridge} />);
    expect(await screen.findByText(en.errors.serverDatabase)).toBeTruthy();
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
    const lost: UiError = { code: 'INTERNAL', key: 'spawnFailed', action: 'openLogs', detail: 'the app did not answer' };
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
    const env = within(nav).getByRole('button', { name: en.control.nav.env });
    expect(document.activeElement).toBe(env);
    fireEvent.click(env);
    expect(env.getAttribute('aria-current')).toBe('page');
    expect(status.getAttribute('aria-current')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: en.control.head.env.title })).toBeTruthy();
    expect(await screen.findByText(en.server.integrations.llm.title)).toBeTruthy();
    expect(screen.queryByText(en.server.services.hub)).toBeNull();
  });

  it('writes sizes the way each language reads them', () => {
    expect(formatBytes(1_234_000_000, 'vi')).toBe('1,2 GB');
    expect(formatBytes(1_234_000_000, 'en')).toBe('1.2 GB');
    expect(formatBytes(340_400_000, 'en')).toBe('340 MB');
  });
});

describe("the server's data", () => {
  it('shows the version and finds a newer one', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      checkServerUpdate: vi.fn(async () => ({ outcome: 'updated' as const, version: '0.3.0' })),
    });
    render(<Root bridge={bridge} />);
    await openTab('update');
    expect(await screen.findByText('0.2.0')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.server.checkUpdate }));
    expect(await screen.findByText(fill(en.server.updated, { version: '0.3.0' }))).toBeTruthy();
  });

  it('says when a newer server needs a newer app, and when the disk is almost full', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      serverData: vi.fn(async () => ({ ...DATA, appTooOld: '0.4.0', lowDisk: true })),
    });
    render(<Root bridge={bridge} />);
    await openTab('update');
    expect(await screen.findByText(fill(en.server.appTooOld, { version: '0.4.0' }))).toBeTruthy();
    expect(screen.getByText(en.server.lowDisk)).toBeTruthy();
  });

  it('lists the backups and restores one only once asked again', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    await openTab('backup');
    const when = formatWhen(BACKUP_AT, 'en');
    expect(await screen.findByText(when)).toBeTruthy();
    expect(screen.getByText(`· ${en.server.inFolder}`)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: en.server.restore })[0]!);
    expect(bridge.restoreBackup).not.toHaveBeenCalled();
    const ask = screen.getByRole('alertdialog');
    expect(ask.textContent).toContain(fill(en.server.restoreTitle, { at: when }));
    fireEvent.click(within(ask).getByRole('button', { name: en.server.restore }));
    await waitFor(() => expect(bridge.restoreBackup).toHaveBeenCalledWith('hub-2026-12-08T02-00-00-000Z.dump'));
  });

  it('shows the last failed update until it is dealt with', async () => {
    const failure: UiError = { code: 'UPDATE_FAILED', key: 'serverUpdateFailed', action: 'openLogs', detail: 'migrate: exit 1' };
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], { serverData: vi.fn(async () => ({ ...DATA, failure })) });
    render(<Root bridge={bridge} />);
    await openTab('update');
    expect(await screen.findByText(en.errors.serverUpdateFailed)).toBeTruthy();
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: en.actions.openLogs }));
    expect(bridge.openLink).toHaveBeenCalledWith('logs');
  });

  it('shows the folder chosen for copies', async () => {
    let folder: string | null = null;
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      serverData: vi.fn(async () => ({ ...DATA, backupFolder: folder })),
      chooseBackupFolder: vi.fn(async () => (folder = '/Volumes/Ổ ngoài/Gomfeed')),
    });
    render(<Root bridge={bridge} />);
    await openTab('backup');
    expect(await screen.findByText(en.server.folderNone)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.server.chooseFolder }));
    expect(await screen.findByText('/Volumes/Ổ ngoài/Gomfeed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.server.clearFolder }));
    await waitFor(() => expect(bridge.clearBackupFolder).toHaveBeenCalled());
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
    expect(within(screen.getByRole('main')).queryByText(en.server.backupsTitle)).toBeNull();
  });

  it('deletes the data only with the word typed, then asks what the computer is for', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    await openTab('backup');
    fireEvent.click(await screen.findByRole('button', { name: en.server.deleteButton }));
    const forever = screen.getByRole('button', { name: en.server.deleteForever });
    expect(forever.hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByLabelText(fill(en.server.deleteConfirm, { word: DELETE_WORD })), { target: { value: 'Gomfeed' } });
    expect(forever.hasAttribute('disabled')).toBe(false);
    fireEvent.click(forever);
    await waitFor(() => expect(bridge.deleteServerData).toHaveBeenCalledWith('Gomfeed'));
    expect(await screen.findByText(en.role.title)).toBeTruthy();
  });
});

describe('sharing the server on the internet', () => {
  it('warns that the address is public, turns sharing on, then shows the address, its QR code and copies it', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const shares = [SHARE_OFF, SHARE_ON];
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      shareState: vi.fn(async () => (shares.length > 1 ? shares.shift() : shares[0]) as ShareState),
    });
    render(<Root bridge={bridge} />);
    await openTab('share');
    expect(await screen.findByText(en.server.share.public)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.server.share.turnOn }));
    expect(await screen.findByText(PUBLIC)).toBeTruthy();
    expect(bridge.shareOn).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('img', { name: en.server.share.qr })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.server.share.copy }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(PUBLIC));
    expect(await screen.findByText(en.server.share.copied)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.server.share.turnOff }));
    await waitFor(() => expect(bridge.shareOff).toHaveBeenCalledTimes(1));
  });

  it('asks for the Tailscale sign-in in the browser, with nothing to install', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_OFF, step: 'login', hasLink: true })),
    });
    render(<Root bridge={bridge} />);
    await openTab('share');
    expect(await screen.findByText(en.server.share.login)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.server.share.openPage }));
    expect(bridge.openLink).toHaveBeenCalledWith('shareLink');
    fireEvent.click(screen.getByRole('button', { name: en.server.share.retry }));
    await waitFor(() => expect(bridge.shareOn).toHaveBeenCalledTimes(1));
  });

  it("sends the computer's approval to Tailscale's machines page", async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_OFF, step: 'connect', hasLink: true, pending: true })),
    });
    render(<Root bridge={bridge} />);
    await openTab('share');
    expect(await screen.findByText(en.server.share.connect)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.server.share.openPage })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.server.share.openMachines }));
    expect(bridge.openLink).toHaveBeenCalledWith('shareLink');
    fireEvent.click(screen.getByRole('button', { name: en.server.share.cancel }));
    await waitFor(() => expect(bridge.shareOff).toHaveBeenCalledTimes(1));
  });

  it('says the sharing tool is broken, with the logs one click away', async () => {
    const broken: UiError = { code: 'SHARE_BROKEN', key: 'serverShareBroken', action: 'openLogs', detail: 'gomfeed-tunnel: not found' };
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_OFF, error: broken })),
    });
    render(<Root bridge={bridge} />);
    await openTab('share');
    const alert = (await screen.findByText(en.errors.serverShareBroken)).closest('[role="alert"]') as HTMLElement;
    fireEvent.click(within(alert).getByRole('button', { name: en.actions.openLogs }));
    expect(bridge.openLink).toHaveBeenCalledWith('logs');
  });

  it('signs out of Tailscale after saying what it changes, and offers it no more', async () => {
    const shares: ShareState[] = [{ ...SHARE_ON, signedIn: true }, SHARE_OFF];
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      shareState: vi.fn(async () => (shares.length > 1 ? shares.shift() : shares[0]) as ShareState),
    });
    render(<Root bridge={bridge} />);
    await openTab('share');
    fireEvent.click(await screen.findByRole('button', { name: en.server.share.signOut }));
    const ask = screen.getByRole('alertdialog');
    expect(within(ask).getByText(en.server.share.signOutBody)).toBeTruthy();
    fireEvent.click(within(ask).getByRole('button', { name: en.server.share.openMachines }));
    expect(bridge.openLink).toHaveBeenCalledWith('tailscaleAdmin');
    expect(bridge.shareSignOut).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole('button', { name: en.server.share.signOutConfirm }));
    await waitFor(() => expect(bridge.shareSignOut).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('button', { name: en.server.share.turnOn })).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.server.share.signOut })).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('keeps the sign-in when the question is cancelled, and while sharing turns on', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_ON, signedIn: true })),
    });
    const { unmount } = render(<Root bridge={bridge} />);
    await openTab('share');
    fireEvent.click(await screen.findByRole('button', { name: en.server.share.signOut }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: en.server.share.cancel }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(bridge.shareSignOut).not.toHaveBeenCalled();
    unmount();

    const turning = fakeBridge({ screen: 'server' }, [RUNNING], {
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_OFF, step: 'working', pending: true, signedIn: true })),
    });
    render(<Root bridge={turning.bridge} />);
    await openTab('share');
    expect((await screen.findByRole('button', { name: en.server.share.signOut })).hasAttribute('disabled')).toBe(true);
  });

  it('holds every other share button while signing out, and retries a failed sign-out', async () => {
    let finish = () => {};
    const signOut = vi
      .fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))
      .mockRejectedValueOnce({ code: 'BUSY', key: 'busy', action: 'retry', detail: '' } satisfies UiError)
      .mockResolvedValue(undefined);
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_ON, signedIn: true })),
      shareSignOut: signOut,
    });
    render(<Root bridge={bridge} />);
    await openTab('share');
    fireEvent.click(await screen.findByRole('button', { name: en.server.share.signOut }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: en.server.share.signOutConfirm }));
    await waitFor(() => expect(screen.getByRole('button', { name: en.server.share.turnOff }).hasAttribute('disabled')).toBe(true));
    finish();
    await waitFor(() => expect(screen.getByRole('button', { name: en.server.share.turnOff }).hasAttribute('disabled')).toBe(false));

    // The second sign-out fails; its retry signs out again instead of turning sharing on.
    fireEvent.click(screen.getByRole('button', { name: en.server.share.signOut }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: en.server.share.signOutConfirm }));
    const alert = (await screen.findByText(en.errors.busy)).closest('[role="alert"]') as HTMLElement;
    fireEvent.click(within(alert).getByRole('button', { name: en.actions.retry }));
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(3));
    expect(bridge.shareOn).not.toHaveBeenCalled();
  });

  it('offers the Tailscale page when sharing is lost to a sign-in', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_ON, step: 'lost', hasLink: true })),
    });
    render(<Root bridge={bridge} />);
    await openTab('share');
    fireEvent.click(await screen.findByRole('button', { name: en.server.share.openPage }));
    expect(bridge.openLink).toHaveBeenCalledWith('shareLink');
  });

  it('waits for the approval with its page one click away, and cancels the wait', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_OFF, step: 'approve', hasLink: true })),
    });
    render(<Root bridge={bridge} />);
    await openTab('share');
    expect(await screen.findByText(en.server.share.approve)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.server.share.openPage }));
    expect(bridge.openLink).toHaveBeenCalledWith('shareLink');
    fireEvent.click(screen.getByRole('button', { name: en.server.share.cancel }));
    await waitFor(() => expect(bridge.shareOff).toHaveBeenCalledTimes(1));
  });

  it('warns before the Tailscale key expires', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_ON, keyDays: 5 })),
    });
    render(<Root bridge={bridge} />);
    await openTab('share');
    expect(await screen.findByText(fill(en.server.share.keyDays, { days: 5 }))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.server.share.openMachines }));
    expect(bridge.openLink).toHaveBeenCalledWith('tailscaleAdmin');
  });

  it('says sharing stopped working, and tries again from the message', async () => {
    const lost: UiError = { code: 'SHARE_LOST', key: 'serverShareLost', action: 'retry', detail: 'funnel is off' };
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_ON, step: 'lost', error: lost })),
    });
    render(<Root bridge={bridge} />);
    await openTab('share');
    expect(await screen.findByText(en.errors.serverShareLost)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.actions.retry }));
    await waitFor(() => expect(bridge.shareOn).toHaveBeenCalledTimes(1));
  });

  it('offers a retry when the reason sharing stopped is only in the logs', async () => {
    const down: UiError = { code: 'TAILSCALE', key: 'serverTailscale', action: 'openLogs', detail: 'tailscale status failed' };
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_ON, step: 'lost', error: down })),
    });
    render(<Root bridge={bridge} />);
    await openTab('share');
    fireEvent.click(await screen.findByRole('button', { name: en.server.share.retry }));
    await waitFor(() => expect(bridge.shareOn).toHaveBeenCalledTimes(1));
  });

  it('offers to cancel, not to start again, a sign-in begun before the window opened', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_OFF, step: 'login', hasLink: true, pending: true })),
    });
    render(<Root bridge={bridge} />);
    await openTab('share');
    fireEvent.click(await screen.findByRole('button', { name: en.server.share.cancel }));
    await waitFor(() => expect(bridge.shareOff).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', { name: en.server.share.retry })).toBeNull();
  });

  it('is not offered until the server runs', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [server({}, { phase: 'stopped' })]);
    render(<Root bridge={bridge} />);
    await openTab('share');
    await screen.findByText(en.server.stoppedTitle);
    expect(screen.queryByText(en.server.share.title)).toBeNull();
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
    // Each setting names the hub's variable it is.
    expect(within(service(I.youtube.title)).getByText('HUB_YOUTUBE_API_KEY')).toBeTruthy();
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
    const undone: UiError = { code: 'INTEGRATIONS_UNDONE', key: 'serverIntegrationsUndone', action: 'openLogs', detail: '' };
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
    expect(await screen.findByText(`${fill(I.import.got, { count: 4 })} ${fill(I.import.skipped, { names: 'DATABASE_URL, HUB_SYSTEM_ADMINS' })}`)).toBeTruthy();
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
  it('says so where the settings would be, with the logs to look at', async () => {
    const unreadable: UiError = { code: 'INTEGRATIONS', key: 'serverIntegrationsFile', action: 'openLogs', detail: 'line 3, column 5' };
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], {
      integrationsState: vi.fn(async () => Promise.reject(unreadable)),
    });
    render(<Root bridge={bridge} />);
    await openTab('env');
    expect(await screen.findByText(en.errors.serverIntegrationsFile)).toBeTruthy();
    expect(screen.queryByRole('group', { name: new RegExp(`^${I.llm.title}`) })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.actions.openLogs }));
    expect(bridge.openLink).toHaveBeenCalledWith('logs');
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
    const parts = within(screen.getByRole('table'));
    expect((parts.getByRole('button', { name: fill(ST.restartPart, { name: 'web server' }) }) as HTMLButtonElement).disabled).toBe(true);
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

  it('says the hub and the web app restart with the database, and restarts one part', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: fill(ST.restartPart, { name: 'database' }) }));
    const ask = await screen.findByRole('alertdialog', { name: fill(ST.restartPartTitle, { name: 'database' }) });
    expect(within(ask).getByText(ST.restartPostgresBody)).toBeTruthy();
    fireEvent.click(within(ask).getByRole('button', { name: en.server.cancel }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(bridge.restartService).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: fill(ST.restartPart, { name: 'web server' }) }));
    const web = await screen.findByRole('alertdialog', { name: fill(ST.restartPartTitle, { name: 'web server' }) });
    expect(within(web).queryByText(ST.restartPostgresBody)).toBeNull();
    fireEvent.click(within(web).getByRole('button', { name: ST.restart }));
    await waitFor(() => expect(bridge.restartService).toHaveBeenCalledWith('web'));
    expect(await screen.findByText(fill(ST.restartedPart, { name: en.server.services.web }))).toBeTruthy();
  });

  it('says why a restart was refused', async () => {
    const busy: UiError = { code: 'BUSY', key: 'busy', action: 'retry', detail: 'a backup runs' };
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], { restartService: vi.fn(async () => Promise.reject(busy)) });
    render(<Root bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: fill(ST.restartPart, { name: 'collector and AI' }) }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: ST.restart }));
    expect(await screen.findByText(en.errors.busy)).toBeTruthy();
    expect(bridge.restartService).toHaveBeenCalledWith('hub');
  });

  it('filters the logs by level and by part, and reads them again while the tab is open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING], { serverLogs });
      render(<Root bridge={bridge} />);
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
      fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: fill(ST.viewLogs, { name: 'web server' }) }));
      await waitFor(() => expect(bridge.serverLogs).toHaveBeenLastCalledWith('web', 'error', expect.any(Number)));
      expect(await within(log).findByText(ST.empty.error)).toBeTruthy();
      expect(screen.getByText(fill(ST.logsOnly, { name: 'web server' }))).toBeTruthy();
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

  it('opens the agent setup from the notice and from the agent row', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    expect(await screen.findByText(ST.agentNotice)).toBeTruthy();
    const agent = within(within(screen.getByRole('table')).getByText(en.server.services.agent).closest('tr')!);
    expect(agent.getByText(ST.agentWaiting)).toBeTruthy();
    fireEvent.click(agent.getByRole('button', { name: ST.openAgent }));
    fireEvent.click(await screen.findByRole('button', { name: en.app.back }));
    expect(await screen.findByText(en.server.runningTitle)).toBeTruthy();
  });

  it('shows a connected agent running with its memory, and no notice', async () => {
    const running = server({
      services: RUNNING.services.map((x) => (x.name === 'agent' ? { ...x, memBytes: 38_000_000 } : x)),
    });
    const { bridge } = fakeBridge({ screen: 'server' }, [running], {
      wizardState: vi.fn(async () => ({ ...WIZARD, step: 'done' as const, profile: 'Default', running: true })),
    });
    render(<Root bridge={bridge} />);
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

  it('puts a switch back and says why when the choice cannot be saved', async () => {
    const refused: UiError = { code: 'INTERNAL', key: 'internal', action: 'openLogs', detail: 'set start at login: denied' };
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
    const writeText = vi.fn(async () => {});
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
