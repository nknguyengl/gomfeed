import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../ui/i18n/en.json';
import type { AppUpdateState, Bridge, FinishResult, MemberState, SwitchResult, UiError, UninstallResult, WizardState } from '../ui/src/lib/bridge';
import { fill } from '../ui/src/lib/i18n';
import { MemberView } from '../ui/src/member';
import { canSignOutAnyway } from '../ui/src/member/account-tab';
import { nameProblem } from '../ui/src/member/profiles-tab';

afterEach(() => cleanup());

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
    uninstall: vi.fn(async (deleteData: boolean): Promise<UninstallResult> => ({ revoked: true, revokeError: null, dataDeleted: deleteData, dataLeft: [] })),
    showAppRemoval: vi.fn(async () => {}),
    openLogsFolder: vi.fn(async () => {}),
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
  fireEvent.click(within(nav).getByRole('button', { name }));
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

  it('walks the four tabs with the arrow keys, the page marked', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()]);
    show(bridge);
    const nav = await screen.findByRole('navigation', { name: en.control.navLabel });
    const status = within(nav).getByRole('button', { name: M.nav.status });
    expect(status.getAttribute('aria-current')).toBe('page');
    status.focus();
    fireEvent.keyDown(status, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(within(nav).getByRole('button', { name: M.nav.profiles }));
    fireEvent.click(within(nav).getByRole('button', { name: M.nav.machine }));
    expect(screen.getByRole('heading', { level: 1, name: M.head.machine.title })).toBeTruthy();
    expect(within(nav).getByRole('button', { name: M.nav.machine }).getAttribute('aria-current')).toBe('page');
  });

  it('pauses the background agent from the status tab', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()]);
    show(bridge);
    fireEvent.click(await screen.findByRole('button', { name: en.tray.pause }));
    await waitFor(() => expect(bridge.setPaused).toHaveBeenCalledWith(true));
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

describe('machine tab', () => {
  it('turns starting with the computer off', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()]);
    show(bridge);
    await openTab(M.nav.machine);
    fireEvent.click(await screen.findByRole('switch', { name: M.machine.autostart }));
    await waitFor(() => expect(bridge.setAutostart).toHaveBeenCalledWith(false));
  });

  it('leaves the switch off limits while the agent cannot start with the computer yet', async () => {
    const { bridge } = fakeBridge([wizard({})], [member({ autostart: null })]);
    show(bridge);
    await openTab(M.nav.machine);
    expect(await screen.findByText(M.machine.autostartUnset)).toBeTruthy();
    expect(screen.getByRole('switch', { name: M.machine.autostart }).getAttribute('aria-disabled')).toBe('true');
  });

  it('uninstalls keeping the logins, then shows what is left to do', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()]);
    show(bridge);
    await openTab(M.nav.machine);
    fireEvent.click(await screen.findByRole('button', { name: M.machine.uninstall }));
    expect(within(screen.getByRole('alertdialog')).getByRole('checkbox', { name: M.machine.deleteData }).getAttribute('aria-checked')).toBe('false');
    confirmIn(M.machine.uninstallAction);
    await waitFor(() => expect(bridge.uninstall).toHaveBeenCalledWith(false));
    expect(await screen.findByRole('heading', { level: 1, name: M.machine.doneTitle })).toBeTruthy();
    expect(screen.getByText(M.machine.revoked)).toBeTruthy();
    expect(screen.getByText(M.machine.dataKept)).toBeTruthy();
    await waitFor(() => expect(bridge.fitMemberWindow).toHaveBeenLastCalledWith(false));
  });

  it('uninstalls with the data when ticked, and says the revoke that failed', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()], {
      uninstall: vi.fn(async (): Promise<UninstallResult> => ({ revoked: false, revokeError: NO_REACH, dataDeleted: true, dataLeft: [] })),
    });
    show(bridge);
    await openTab(M.nav.machine);
    fireEvent.click(await screen.findByRole('button', { name: M.machine.uninstall }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('checkbox', { name: M.machine.deleteData }));
    confirmIn(M.machine.uninstallAction);
    await waitFor(() => expect(bridge.uninstall).toHaveBeenCalledWith(true));
    expect(await screen.findByText(M.machine.notRevoked)).toBeTruthy();
    expect(screen.getByText(M.machine.dataDeleted)).toBeTruthy();
  });

  it('says which data folders could not be deleted', async () => {
    const { bridge } = fakeBridge([wizard({})], [member()], {
      uninstall: vi.fn(async (): Promise<UninstallResult> => ({ revoked: true, revokeError: null, dataDeleted: false, dataLeft: ['/home/x/gomfeed-agent: busy'] })),
    });
    show(bridge);
    await openTab(M.nav.machine);
    fireEvent.click(await screen.findByRole('button', { name: M.machine.uninstall }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('checkbox', { name: M.machine.deleteData }));
    confirmIn(M.machine.uninstallAction);
    expect(await screen.findByText(M.machine.dataLeft)).toBeTruthy();
    expect(screen.queryByText(M.machine.dataDeleted)).toBeNull();
  });
});
