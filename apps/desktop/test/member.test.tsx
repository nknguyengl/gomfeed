import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../ui/i18n/en.json';
import type { AppUpdateState, Bridge, FinishResult, LogLine, MemberState, SwitchResult, UiError, UninstallResult, WizardState } from '../ui/src/lib/bridge';
import { fill } from '../ui/src/lib/i18n';
import { MemberView } from '../ui/src/member';
import { canSignOutAnyway } from '../ui/src/member/account-tab';
import { nameProblem } from '../ui/src/member/profiles-tab';

afterEach(() => {
  cleanup();
  // A toast left showing when a test ends would be shown again by the next test's window.
  toast.dismiss();
});

const M = en.member;
const APP_UPDATE: AppUpdateState = { current: '0.2.0', checkedAt: null, available: null, task: null, failure: null };

function wizard(over: Partial<WizardState>): WizardState {
  return {
    lang: 'en',
    appVersion: '0.2.0',
    step: 'done',
    verdict: 'current',
    source: null,
    engineVersion: '0.1.10',
    profile: 'Default',
    profileLogin: null,
    running: true,
    confirmWrites: false,
    error: null,
    hubUrl: 'https://gomfeed.example',
    localHub: null,
    ...over,
  };
}

function member(over: Partial<MemberState> = {}): MemberState {
  return {
    tray: 'running',
    loggedIn: true,
    account: { workspaceName: 'Shop A', workspaceId: 'ws-a', hubUrl: 'https://gomfeed.example', ownerName: 'Lan', agentId: 'agent-1' },
    profiles: [
      { name: 'default', chromeProfile: true, networks: ['Facebook'], windowOpen: true },
      { name: 'sales', chromeProfile: true, networks: null, windowOpen: false },
    ],
    autostart: true,
    server: false,
    running: true,
    engineVersion: '0.1.10',
    appVersion: '0.2.0',
    logsDir: '/Users/me/Library/Logs/gomfeed',
    error: null,
    ...over,
  };
}

const NO_REACH: UiError = { code: 'UPSTREAM_BROKEN', key: 'upstreamBroken', action: 'retry', detail: 'fetch failed' };

/** A bridge for the member window; `states` answers member_state in turn (the last one repeats). */
function fakeBridge(steps: WizardState[], states: MemberState[], over: Partial<Bridge> = {}) {
  const stepQueue = [...steps];
  const queue = [...states];
  const listeners: Record<string, (arg?: unknown) => void> = {};
  const on = (name: string) => async (cb: (arg?: unknown) => void) => {
    listeners[name] = cb;
    return () => delete listeners[name];
  };
  const bridge = {
    wizardState: vi.fn(async () => (stepQueue.length > 1 ? stepQueue.shift() : stepQueue[0]) as WizardState),
    memberState: vi.fn(async () => (queue.length > 1 ? queue.shift() : queue[0]) as MemberState),
    fitMemberWindow: vi.fn(async () => {}),
    setPaused: vi.fn(async () => {}),
    switchWorkspace: vi.fn(async (): Promise<SwitchResult> => ({ workspaceId: 'ws-b', previous: { agentId: 'agent-1', outcome: 'revoked', reason: null }, restartFailed: false })),
    signOut: vi.fn(async () => {}),
    addProfile: vi.fn(async (name: string) => ['default', 'sales', name]),
    removeProfile: vi.fn(async () => ['default']),
    openProfileNamed: vi.fn(async () => {}),
    setAutostart: vi.fn(async () => {}),
    usageStats: vi.fn(async () => true),
    setUsageStats: vi.fn(async (on: boolean) => on),
    uninstall: vi.fn(async (deleteData: boolean): Promise<UninstallResult> => ({ revoked: true, revokeError: null, dataDeleted: deleteData, dataLeft: [] })),
    showAppRemoval: vi.fn(async () => {}),
    openAgentLogs: vi.fn(async () => {}),
    agentLogs: vi.fn(async () => []),
    saveServerDiagnostics: vi.fn(async () => ({ missing: [] })),
    saveAgentDiagnostics: vi.fn(async () => ({ missing: [] })),
    revealDiagnostics: vi.fn(async () => {}),
    installEngine: vi.fn(async () => {}),
    login: vi.fn(async () => {}),
    reopenLoginPage: vi.fn(async () => true),
    cancel: vi.fn(async () => true),
    openProfile: vi.fn(async () => {}),
    profileStatus: vi.fn(async () => null),
    finish: vi.fn(async (): Promise<FinishResult> => ({ checks: [], started: true })),
    answerWrites: vi.fn(async () => {}),
    openLink: vi.fn(async () => true),
    onInstallLog: on('install-log'),
    onUninstallLog: on('uninstall-log'),
    onLoginUrl: on('login-url'),
    onShown: on('wizard-shown'),
    close: vi.fn(async () => {}),
    appUpdateState: vi.fn(async (): Promise<AppUpdateState> => APP_UPDATE),
    appUpdateCheck: vi.fn(async () => null),
    appUpdateInstall: vi.fn(async () => {}),
    appUpdateTakeOpen: vi.fn(async () => false),
    onAppUpdate: on('app-update'),
    onAppUpdateOpen: on('app-update-open'),
    ...over,
  } as unknown as Bridge;
  return { bridge, fire: (name: string, arg?: unknown) => listeners[name]?.(arg) };
}

function show(bridge: Bridge) {
  return render(<MemberView bridge={bridge} lang="en" language="system" onLanguage={async () => {}} version="0.2.0" />);
}

async function openTab(name: string) {
  const nav = await screen.findByRole('navigation', { name: en.control.navLabel });
  // The Maintenance group shows once the window knows this is not the server's computer.
  fireEvent.click(await within(nav).findByRole('button', { name }));
  return screen.findByRole('heading', { level: 1 });
}

function confirmIn(action: string) {
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: action }));
}

describe('member window', () => {
  it('shows the setup steps until Gomfeed is set up here, with the window kept small', async () => {
    const { bridge } = fakeBridge([wizard({ step: 'login', running: false })], [member()]);
    show(bridge);
    expect(await screen.findByRole('heading', { level: 2, name: en.sheet.rows[2] })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: en.control.navLabel })).toBeNull();
    await waitFor(() => expect(bridge.fitMemberWindow).toHaveBeenLastCalledWith(false));
    expect(bridge.memberState).not.toHaveBeenCalled();
  });

  it('opens on the settings once set up, and back to the steps from there', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()]);
    show(bridge);
    expect(await screen.findByRole('heading', { level: 1, name: M.head.status.title })).toBeTruthy();
    await waitFor(() => expect(bridge.fitMemberWindow).toHaveBeenLastCalledWith(true));
    expect(await screen.findByText(M.status.lines.running)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: M.openSetup })[0]!);
    fireEvent.click(await screen.findByRole('button', { name: en.app.back }));
    expect(await screen.findByRole('heading', { level: 1, name: M.head.status.title })).toBeTruthy();
  });

  it('goes to the steps when the tray asks to turn posting on', async () => {
    const { bridge, fire } = fakeBridge([wizard({}), wizard({ confirmWrites: true })], [member()]);
    show(bridge);
    await screen.findByRole('heading', { level: 1, name: M.head.status.title });
    await act(async () => fire('wizard-shown'));
    await waitFor(() => expect(screen.queryByRole('navigation', { name: en.control.navLabel })).toBeNull());
  });

  it('walks the four tabs in two groups with the arrow keys, the page marked', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()]);
    show(bridge);
    const nav = await screen.findByRole('navigation', { name: en.control.navLabel });
    expect(await within(nav).findByText(M.navGroups.maintenance)).toBeTruthy();
    expect(within(nav).getByText(M.navGroups.agent)).toBeTruthy();
    const status = within(nav).getByRole('button', { name: M.nav.status });
    expect(status.getAttribute('aria-current')).toBe('page');
    status.focus();
    fireEvent.keyDown(status, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(within(nav).getByRole('button', { name: M.nav.profiles }));
    for (const name of [M.nav.status, M.nav.profiles, M.nav.account, M.nav.update]) expect(within(nav).getByRole('button', { name })).toBeTruthy();
    fireEvent.click(within(nav).getByRole('button', { name: M.nav.update }));
    expect(screen.getByRole('heading', { level: 1, name: M.head.update.title })).toBeTruthy();
    expect(within(nav).getByRole('button', { name: M.nav.update }).getAttribute('aria-current')).toBe('page');
  });

  it('names the background part at the foot of the sidebar, or says it is not installed', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()]);
    show(bridge);
    const nav = await screen.findByRole('navigation', { name: en.control.navLabel });
    const row = (await within(nav.parentElement!).findByText(M.foot.engine)).parentElement!;
    expect(within(row).getByText('0.1.10')).toBeTruthy();
    cleanup();

    const none = fakeBridge([wizard({})], [member({ engineVersion: null })]);
    show(none.bridge);
    const nav2 = await screen.findByRole('navigation', { name: en.control.navLabel });
    const row2 = (await within(nav2.parentElement!).findByText(M.foot.engine)).parentElement!;
    expect(within(row2).getByText(M.foot.none)).toBeTruthy();
  });
});

describe('status tab', () => {
  it('says what this computer does and for whom, and pauses it', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()]);
    show(bridge);
    expect(await screen.findByRole('heading', { level: 2, name: M.status.headlines.running })).toBeTruthy();
    expect(screen.getByText(M.status.lines.running)).toBeTruthy();
    expect(screen.getByText(M.status.readsFor)).toBeTruthy();
    expect(screen.getByText('Shop A')).toBeTruthy();
    expect(screen.getByText('https://gomfeed.example')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.tray.openHub }));
    expect(bridge.openLink).toHaveBeenCalledWith('hub');
    fireEvent.click(screen.getByRole('button', { name: en.tray.pause }));
    await waitFor(() => expect(bridge.setPaused).toHaveBeenCalledWith(true));
  });

  it('resumes a paused computer, and shows no workspace when signed out', async () => {
    const { bridge } = fakeBridge([wizard({})], [member({ tray: 'paused', running: false, account: null })]);
    show(bridge);
    expect(await screen.findByRole('heading', { level: 2, name: M.status.headlines.paused })).toBeTruthy();
    expect(screen.queryByText(M.status.readsFor)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.tray.resume }));
    await waitFor(() => expect(bridge.setPaused).toHaveBeenCalledWith(false));
  });

  it('asks for a social media login and goes to the Chrome windows', async () => {
    const { bridge } = fakeBridge([wizard({})], [member({ tray: 'needNetworkLogin' })]);
    show(bridge);
    fireEvent.click(await screen.findByRole('button', { name: M.status.noticeAction }));
    expect(await screen.findByRole('heading', { level: 1, name: M.head.profiles.title })).toBeTruthy();
    cleanup();

    const fine = fakeBridge([wizard({})], [member()]);
    show(fine.bridge);
    await screen.findByRole('heading', { level: 2, name: M.status.headlines.running });
    expect(screen.queryByRole('button', { name: M.status.noticeAction })).toBeNull();
  });

  it('reads the agent logs only while they are open', async () => {
    const lines: LogLine[] = [
      { at: Date.UTC(2026, 11, 12, 9, 31), source: 'agent', level: 'warn', text: 'hub unreachable: fetch failed; retrying in 4.2s' },
      { at: Date.UTC(2026, 11, 12, 9, 32), source: 'launcher', level: 'info', text: 'started agent 0.1.10' },
    ];
    const { bridge } = fakeBridge([wizard({})], [member()], { agentLogs: vi.fn(async () => lines) });
    show(bridge);
    await screen.findByRole('heading', { level: 2, name: M.status.headlines.running });
    expect(bridge.agentLogs).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('region', { name: en.server.status.logsTitle })).getByRole('button', { name: en.app.showLog }));
    const log = await screen.findByRole('log', { name: en.server.status.logsLabel });
    expect(await within(log).findByText(/hub unreachable/)).toBeTruthy();
    expect(within(log).getByText(/\[Launcher\] started agent/)).toBeTruthy();
    expect(bridge.agentLogs).toHaveBeenCalledWith('info', expect.any(Number));
  });

  it('saves the diagnostic bundle of the agent, not of a server', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()], { saveAgentDiagnostics: vi.fn(async () => ({ missing: ['doctor' as const] })) });
    show(bridge);
    const B = en.server.status.logsBundle;
    fireEvent.click(await screen.findByRole('button', { name: B.save }));
    expect(await screen.findByText(fill(B.missing, { parts: B.parts.doctor }))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: B.openFolder }));
    await waitFor(() => expect(bridge.revealDiagnostics).toHaveBeenCalledTimes(1));
    expect(bridge.saveServerDiagnostics).not.toHaveBeenCalled();
  });

  it('opens the logs folder from the head of the tab', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()]);
    show(bridge);
    fireEvent.click(await screen.findByRole('button', { name: en.server.logs }));
    await waitFor(() => expect(bridge.openAgentLogs).toHaveBeenCalled());
  });

  it('says so when the logs folder does not open', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()], { openAgentLogs: vi.fn(async () => Promise.reject(NO_REACH)) });
    show(bridge);
    fireEvent.click(await screen.findByRole('button', { name: en.server.logs }));
    expect(await screen.findByText(en.errors.upstreamBroken)).toBeTruthy();
  });

  it('keeps the switch still while the computer is checked, and the checks while the switch saves', async () => {
    let finish: (r: FinishResult) => void = () => {};
    const { bridge } = fakeBridge([wizard({})], [member()], { finish: vi.fn(() => new Promise<FinishResult>((r) => (finish = r))) });
    show(bridge);
    fireEvent.click(await screen.findByRole('button', { name: M.status.check }));
    await waitFor(() => expect(screen.getByRole('switch', { name: M.status.autostart }).getAttribute('aria-disabled')).toBe('true'));
    await act(async () => finish({ checks: [] } as unknown as FinishResult));
    await waitFor(() => expect(screen.getByRole('switch', { name: M.status.autostart }).getAttribute('aria-disabled')).not.toBe('true'));
  });

  it('turns starting with the computer off', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()]);
    show(bridge);
    fireEvent.click(await screen.findByRole('switch', { name: M.status.autostart }));
    await waitFor(() => expect(bridge.setAutostart).toHaveBeenCalledWith(false));
    expect(screen.getByText(M.status.autostartBody)).toBeTruthy();
  });

  it('turns the install statistics off, and puts the switch back with a retry when that fails', async () => {
    const refused: UiError = { code: 'INTERNAL', key: 'internal', action: 'retry', detail: 'save the choices: denied' };
    const setUsageStats = vi.fn(async (on: boolean) => on).mockRejectedValueOnce(refused);
    const { bridge } = fakeBridge([wizard({})], [member()], { usageStats: vi.fn(async () => true), setUsageStats });
    show(bridge);
    const stats = await screen.findByRole('switch', { name: en.usage.label });
    expect(screen.getByText(en.usage.body)).toBeTruthy();
    await waitFor(() => expect(stats.getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(stats);
    expect(await screen.findByText(en.errors.internal)).toBeTruthy();
    await waitFor(() => expect(stats.getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: en.actions.retry }));
    await waitFor(() => expect(setUsageStats).toHaveBeenLastCalledWith(false));
    await waitFor(() => expect(stats.getAttribute('aria-checked')).toBe('false'));
    expect(screen.queryByText(en.errors.internal)).toBeNull();
  });

  it('leaves the switch off limits while the agent cannot start with the computer yet', async () => {
    const { bridge } = fakeBridge([wizard({})], [member({ autostart: null })]);
    show(bridge);
    expect(await screen.findByText(M.status.autostartUnset)).toBeTruthy();
    expect(screen.getByRole('switch', { name: M.status.autostart }).getAttribute('aria-disabled')).toBe('true');
  });
});

describe('account tab', () => {
  it('shows the workspace, and a computer moved to another workspace', async () => {
    const { bridge, fire } = fakeBridge([wizard({})], [member()]);
    let done!: (r: SwitchResult) => void;
    vi.mocked(bridge.switchWorkspace).mockImplementation(() => new Promise((r) => (done = r)));
    show(bridge);
    await openTab(M.nav.account);
    expect(await screen.findByText('Shop A')).toBeTruthy();
    expect(screen.getByText('Lan')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: M.account.switchAction }));
    for (const point of M.account.switchPoints) expect(screen.getByText(point)).toBeTruthy();
    confirmIn(M.account.switchAction);
    act(() => fire('login-url', 'https://gomfeed.example/login'));
    expect(await screen.findByLabelText(M.account.switchWaiting)).toBeTruthy();
    vi.mocked(bridge.memberState).mockResolvedValue(member({ account: { ...member().account!, workspaceName: 'Shop B', workspaceId: 'ws-b' } }));
    await act(async () => done({ workspaceId: 'ws-b', previous: { agentId: 'agent-1', outcome: 'revoked', reason: null }, restartFailed: false }));
    expect(await screen.findByText(fill(M.account.switched, { name: 'Shop B' }))).toBeTruthy();
    expect(screen.queryByText(fill(M.account.kept, { name: 'Shop A' }))).toBeNull();
    expect(screen.queryByText(M.account.sameWorkspace)).toBeNull();
  });

  it('warns when the member approved the workspace left again', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()], {
      switchWorkspace: vi.fn(async (): Promise<SwitchResult> => ({ workspaceId: 'ws-a', previous: { agentId: 'agent-1', outcome: 'revoked', reason: null }, restartFailed: false })),
    });
    show(bridge);
    await openTab(M.nav.account);
    fireEvent.click(await screen.findByRole('button', { name: M.account.switchAction }));
    confirmIn(M.account.switchAction);
    expect(await screen.findByText(M.account.sameWorkspace)).toBeTruthy();
  });

  it('says when the computer left behind could not be revoked, and when the agent did not start again', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()], {
      switchWorkspace: vi.fn(async (): Promise<SwitchResult> => ({ workspaceId: 'ws-b', previous: { agentId: 'agent-1', outcome: 'kept', reason: 'fetch failed' }, restartFailed: true })),
    });
    show(bridge);
    await openTab(M.nav.account);
    fireEvent.click(await screen.findByRole('button', { name: M.account.switchAction }));
    confirmIn(M.account.switchAction);
    expect(await screen.findByText(fill(M.account.kept, { name: 'Shop A' }))).toBeTruthy();
    expect(screen.getByText(M.account.restartFailed)).toBeTruthy();
  });

  it('says nothing when the member cancels the switch', async () => {
    const cancelled: UiError = { code: 'CANCELLED', key: 'cancelled', action: 'retry', detail: '' };
    const { bridge } = fakeBridge([wizard({})], [member()], { switchWorkspace: vi.fn(async () => Promise.reject(cancelled)) });
    show(bridge);
    await openTab(M.nav.account);
    fireEvent.click(await screen.findByRole('button', { name: M.account.switchAction }));
    confirmIn(M.account.switchAction);
    await waitFor(() => expect(bridge.switchWorkspace).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole('button', { name: M.account.switchAction }).hasAttribute('disabled')).toBe(false));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('signs out after revoking, and back to the steps', async () => {
    const { bridge } = fakeBridge([wizard({}), wizard({ step: 'login' })], [member()]);
    show(bridge);
    await openTab(M.nav.account);
    fireEvent.click(await screen.findByRole('button', { name: M.account.signOutAction }));
    confirmIn(M.account.signOutAction);
    await waitFor(() => expect(bridge.signOut).toHaveBeenCalledWith(true));
    await waitFor(() => expect(screen.queryByRole('navigation', { name: en.control.navLabel })).toBeNull());
  });

  it('asks again before signing out without the revoke Gomfeed could not do', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()]);
    vi.mocked(bridge.signOut).mockImplementation(async (revoke: boolean) => {
      if (revoke) throw NO_REACH;
    });
    show(bridge);
    await openTab(M.nav.account);
    fireEvent.click(await screen.findByRole('button', { name: M.account.signOutAction }));
    confirmIn(M.account.signOutAction);
    expect(await screen.findByRole('heading', { name: M.account.forceTitle })).toBeTruthy();
    confirmIn(M.account.forceAction);
    await waitFor(() => expect(bridge.signOut).toHaveBeenLastCalledWith(false));
  });

  it('signs out without the revoke only when Gomfeed did not answer or is too old', () => {
    expect(canSignOutAnyway(NO_REACH)).toBe(true);
    expect(canSignOutAnyway({ code: 'NEED_SETUP', key: 'hubTooOld', action: 'copyDetails', detail: '' })).toBe(true);
    expect(canSignOutAnyway({ code: 'NEED_SETUP', key: 'needSetup', action: 'reinstall', detail: 'credentials invalid' })).toBe(true);
    expect(canSignOutAnyway({ code: 'NEED_LOGIN', key: 'needLogin', action: 'loginAgain', detail: '' })).toBe(false);
  });
});

describe('profiles tab', () => {
  it('lists the Chrome windows with their networks and opens one', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()]);
    show(bridge);
    await openTab(M.nav.profiles);
    expect(await screen.findByText('Facebook')).toBeTruthy();
    expect(screen.getByText(M.profiles.windowOpen)).toBeTruthy();
    expect(screen.getByText(M.profiles.closed)).toBeTruthy();
    const row = screen.getByText('sales').closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: M.profiles.open }));
    expect(bridge.openProfileNamed).toHaveBeenCalledWith('sales');
  });

  it('adds a window with a good name, and refuses a bad one before asking', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()]);
    show(bridge);
    await openTab(M.nav.profiles);
    const input = await screen.findByPlaceholderText(M.profiles.addPlaceholder);
    fireEvent.change(input, { target: { value: 'Sales' } });
    expect(screen.getByText(M.profiles.exists)).toBeTruthy();
    fireEvent.change(input, { target: { value: 'a/b' } });
    expect(screen.getByText(M.profiles.invalid)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: M.profiles.addAction }));
    expect(bridge.addProfile).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'Shop 2' } });
    fireEvent.click(screen.getByRole('button', { name: M.profiles.addAction }));
    await waitFor(() => expect(bridge.addProfile).toHaveBeenCalledWith('Shop 2'));
    expect(await screen.findByText(fill(M.profiles.added, { name: 'Shop 2' }))).toBeTruthy();
  });

  it("says the agent's refusal in the window's words", async () => {
    const tooMany: UiError = { code: 'BAD_INPUT', key: 'engineMismatch', action: 'copyDetails', detail: 'an agent has at most 20 profiles' };
    const { bridge } = fakeBridge([wizard({})], [member()], { addProfile: vi.fn(async () => Promise.reject(tooMany)) });
    show(bridge);
    await openTab(M.nav.profiles);
    fireEvent.change(await screen.findByPlaceholderText(M.profiles.addPlaceholder), { target: { value: 'More' } });
    fireEvent.click(screen.getByRole('button', { name: M.profiles.addAction }));
    expect(await screen.findByText(M.profiles.tooMany)).toBeTruthy();
  });

  it('removes a window after asking, but never the last one', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()]);
    show(bridge);
    await openTab(M.nav.profiles);
    const row = (await screen.findByText('sales')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: M.profiles.remove }));
    confirmIn(M.profiles.removeAction);
    await waitFor(() => expect(bridge.removeProfile).toHaveBeenCalledWith('sales'));
    cleanup();

    const only = fakeBridge([wizard({})], [member({ profiles: [member().profiles[0]!] })]);
    show(only.bridge);
    await openTab(M.nav.profiles);
    expect(await screen.findByText(M.profiles.lastHint)).toBeTruthy();
    expect(screen.getByRole('button', { name: M.profiles.remove }).hasAttribute('disabled')).toBe(true);
  });

  it('checks a name as the agent does', () => {
    const profiles = member().profiles;
    expect(nameProblem(en, 'Shop 2', profiles)).toBeNull();
    // The agent takes unaccented names only, starting with a letter or digit.
    expect(nameProblem(en, 'Cửa hàng 2', profiles)).toBe(M.profiles.invalid);
    expect(nameProblem(en, '-x', profiles)).toBe(M.profiles.invalid);
    expect(nameProblem(en, 'DEFAULT', profiles)).toBe(M.profiles.exists);
    expect(nameProblem(en, 'x'.repeat(65), profiles)).toBe(M.profiles.invalid);
    expect(nameProblem(en, '../x', profiles)).toBe(M.profiles.invalid);
  });
});

describe('update tab', () => {
  it('uninstalls keeping the logins, then shows what is left to do', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()]);
    show(bridge);
    await openTab(M.nav.update);
    fireEvent.click(await screen.findByRole('button', { name: M.update.uninstall }));
    expect(within(screen.getByRole('alertdialog')).getByRole('checkbox', { name: M.update.deleteData }).getAttribute('aria-checked')).toBe('false');
    confirmIn(M.update.uninstallAction);
    await waitFor(() => expect(bridge.uninstall).toHaveBeenCalledWith(false));
    expect(await screen.findByRole('heading', { level: 1, name: M.update.doneTitle })).toBeTruthy();
    expect(screen.getByText(M.update.revoked)).toBeTruthy();
    expect(screen.getByText(M.update.dataKept)).toBeTruthy();
    await waitFor(() => expect(bridge.fitMemberWindow).toHaveBeenLastCalledWith(false));
  });

  it('uninstalls with the data when ticked, and says the revoke that failed', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()], {
      uninstall: vi.fn(async (): Promise<UninstallResult> => ({ revoked: false, revokeError: NO_REACH, dataDeleted: true, dataLeft: [] })),
    });
    show(bridge);
    await openTab(M.nav.update);
    fireEvent.click(await screen.findByRole('button', { name: M.update.uninstall }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('checkbox', { name: M.update.deleteData }));
    confirmIn(M.update.uninstallAction);
    await waitFor(() => expect(bridge.uninstall).toHaveBeenCalledWith(true));
    expect(await screen.findByText(M.update.notRevoked)).toBeTruthy();
    expect(screen.getByText(M.update.dataDeleted)).toBeTruthy();
  });

  it('says which data folders could not be deleted', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()], {
      uninstall: vi.fn(async (): Promise<UninstallResult> => ({ revoked: true, revokeError: null, dataDeleted: false, dataLeft: ['/home/x/gomfeed-agent: busy'] })),
    });
    show(bridge);
    await openTab(M.nav.update);
    fireEvent.click(await screen.findByRole('button', { name: M.update.uninstall }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('checkbox', { name: M.update.deleteData }));
    confirmIn(M.update.uninstallAction);
    expect(await screen.findByText(M.update.dataLeft)).toBeTruthy();
    expect(screen.queryByText(M.update.dataDeleted)).toBeNull();
  });
});

describe("on the server's computer, in the agent's own window", () => {
  it('switches workspace on the Gomfeed it runs, and starts only the agent at login', async () => {
    const { bridge } = fakeBridge([wizard({})], [member({ server: true })]);
    show(bridge);
    await openTab(M.nav.account);
    expect(await screen.findByText('Shop A')).toBeTruthy();
    expect(screen.getByText(M.server.switchHelp)).toBeTruthy();
    expect(screen.getByRole('button', { name: M.account.switchAction })).toBeTruthy();

    await openTab(M.nav.status);
    const autostart = await screen.findByRole('switch', { name: M.status.autostart });
    expect(screen.getByText(M.server.autostartBody)).toBeTruthy();
    fireEvent.click(autostart);
    await waitFor(() => expect(bridge.setAutostart).toHaveBeenCalledWith(false));
  });

  it('has no Updates tab, so neither the app update nor removing Gomfeed, which would stop the server too', async () => {
    const { bridge } = fakeBridge([wizard({})], [member({ server: true })]);
    show(bridge);
    const nav = await screen.findByRole('navigation', { name: en.control.navLabel });
    expect(await screen.findByRole('switch', { name: M.status.autostart })).toBeTruthy();
    for (const name of [M.nav.status, M.nav.profiles, M.nav.account]) expect(within(nav).getByRole('button', { name })).toBeTruthy();
    expect(within(nav).queryByRole('button', { name: M.nav.update })).toBeNull();
    expect(within(nav).queryByText(M.navGroups.maintenance)).toBeNull();
    expect(screen.queryByRole('button', { name: M.update.uninstall })).toBeNull();
    // The app's install statistics switch lives in the Gomfeed window, with its other choices.
    expect(screen.queryByRole('switch', { name: en.usage.label })).toBeNull();
  });
});

describe("the app's update in the member window", () => {
  const FOUND: AppUpdateState = { ...APP_UPDATE, available: { version: '0.3.0', notes: '', date: '2026-12-10T00:00:00Z' } };

  it("offers a member's computer the new app on the Updates tab, marked new", async () => {
    const { bridge } = fakeBridge([wizard({})], [member()], { appUpdateState: vi.fn(async () => FOUND) });
    show(bridge);
    const nav = await screen.findByRole('navigation', { name: en.control.navLabel });
    const update = await within(nav).findByRole('button', { name: new RegExp(M.nav.update) });
    await waitFor(() => expect(within(update).getByText(en.control.badge.new)).toBeTruthy());
    // The status tab no longer carries the update line.
    expect(screen.queryByText(fill(en.appUpdate.line, { version: '0.3.0' }))).toBeNull();
    fireEvent.click(update);
    expect(await screen.findByText(fill(en.appUpdate.found, { version: '0.3.0' }))).toBeTruthy();
    expect(screen.getByText(M.update.appNote)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.appUpdate.install }));
    await waitFor(() => expect(bridge.appUpdateInstall).toHaveBeenCalled());
  });

  it('shows how far an install from the tray got on the Updates tab', async () => {
    const { bridge, fire } = fakeBridge([wizard({})], [member()], { appUpdateState: vi.fn(async () => FOUND) });
    show(bridge);
    await screen.findByRole('heading', { level: 1, name: M.head.status.title });
    await act(async () => fire('app-update', { ...FOUND, task: { kind: 'downloading', got: 10, total: 100 } }));
    expect(await screen.findByRole('heading', { level: 1, name: M.head.update.title })).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: en.appUpdate.downloadLabel })).toBeTruthy();
  });

  it("stays on the tab it shows when the server's computer installs from the tray", async () => {
    const { bridge, fire } = fakeBridge([wizard({})], [member({ server: true })], { appUpdateState: vi.fn(async () => FOUND) });
    show(bridge);
    await screen.findByRole('heading', { level: 1, name: M.head.status.title });
    await act(async () => fire('app-update', { ...FOUND, task: { kind: 'downloading', got: 10, total: 100 } }));
    expect(screen.getByRole('heading', { level: 1, name: M.head.status.title })).toBeTruthy();
    expect(screen.queryByRole('progressbar', { name: en.appUpdate.downloadLabel })).toBeNull();
  });

  it("leaves the server's computer to update from the server's window, which waits for its work", async () => {
    const { bridge } = fakeBridge([wizard({})], [member({ server: true })], { appUpdateState: vi.fn(async () => FOUND) });
    show(bridge);
    expect(await screen.findByText(M.status.lines.running)).toBeTruthy();
    await waitFor(() => expect(bridge.appUpdateState).toHaveBeenCalled());
    expect(screen.queryByText(fill(en.appUpdate.line, { version: '0.3.0' }))).toBeNull();
    expect(screen.queryByText(en.control.badge.new)).toBeNull();
    expect(screen.queryByRole('button', { name: en.appUpdate.install })).toBeNull();
  });
});
