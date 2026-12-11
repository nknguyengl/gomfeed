import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../ui/i18n/en.json';
import type { Bridge, ServerPrefs, ShareState, Tailnet, UiError } from '../ui/src/lib/bridge';
import { fill, StringsContext } from '../ui/src/lib/i18n';
import { keyExpiryText, ShareTab } from '../ui/src/control/share-tab';

afterEach(cleanup);

const SHARE_OFF: ShareState = { step: 'off', url: null, hasLink: false, keyDays: null, error: null, pending: false, signedIn: false, node: null };
const PUBLIC = 'https://gomfeed.example.ts.net';
const SHARE_ON: ShareState = { ...SHARE_OFF, step: 'on', url: PUBLIC };
const NODE: Tailnet = { machine: 'gomfeed', account: 'someone@example.com', keyExpiry: '2027-06-08T12:00:00Z' };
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
const A = en.server.share.account;

/** The calls the share tab makes; the window's other calls stay out of these tests. */
function fakeBridge(over: Partial<Bridge> = {}) {
  return {
    shareState: vi.fn(async () => SHARE_OFF),
    shareOn: vi.fn(async () => {}),
    shareOff: vi.fn(async () => {}),
    shareQr: vi.fn(async () => ['101', '010', '101']),
    shareSignOut: vi.fn(async () => {}),
    openLink: vi.fn(async () => true),
    ...over,
    // The tab reaches only the calls above; a full bridge would add nothing to what these tests check.
  } as unknown as Bridge;
}

function renderTab(bridge: Bridge, props: { prefs?: ServerPrefs | null; saving?: boolean; onPrefs?: (patch: Partial<ServerPrefs>) => void } = {}) {
  return render(
    <StringsContext.Provider value={en}>
      <ShareTab
        bridge={bridge}
        lang="en"
        reload=""
        prefs={props.prefs === undefined ? PREFS : props.prefs}
        saving={props.saving ?? false}
        onPrefs={props.onPrefs ?? (() => {})}
      />
    </StringsContext.Provider>,
  );
}

/** The value next to a label in the account card. */
function accountValue(label: string): string {
  const term = screen.getByText(label, { selector: 'dt' });
  return term.nextElementSibling?.textContent ?? '';
}

describe('sharing the server on the internet', () => {
  it('warns that the address is public, turns sharing on, then shows the address, its QR code and copies it', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const shares = [SHARE_OFF, SHARE_ON];
    const bridge = fakeBridge({
      shareState: vi.fn(async () => (shares.length > 1 ? shares.shift() : shares[0]) as ShareState),
    });
    renderTab(bridge);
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
    const bridge = fakeBridge({
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_OFF, step: 'login', hasLink: true })),
    });
    renderTab(bridge);
    expect(await screen.findByText(en.server.share.login)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.server.share.openPage }));
    expect(bridge.openLink).toHaveBeenCalledWith('shareLink');
    fireEvent.click(screen.getByRole('button', { name: en.server.share.retry }));
    await waitFor(() => expect(bridge.shareOn).toHaveBeenCalledTimes(1));
  });

  it("sends the computer's approval to Tailscale's machines page", async () => {
    const bridge = fakeBridge({
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_OFF, step: 'connect', hasLink: true, pending: true })),
    });
    renderTab(bridge);
    expect(await screen.findByText(en.server.share.connect)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.server.share.openPage })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.server.share.openMachines }));
    expect(bridge.openLink).toHaveBeenCalledWith('shareLink');
    fireEvent.click(screen.getByRole('button', { name: en.server.share.cancel }));
    await waitFor(() => expect(bridge.shareOff).toHaveBeenCalledTimes(1));
  });

  it('says the sharing tool is broken, with what went wrong one click from the clipboard', async () => {
    const broken: UiError = { code: 'SHARE_BROKEN', key: 'serverShareBroken', action: 'copyDetails', detail: 'gomfeed-tunnel: not found' };
    const bridge = fakeBridge({
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_OFF, error: broken })),
    });
    renderTab(bridge);
    const alert = (await screen.findByText(en.errors.serverShareBroken)).closest('[role="alert"]') as HTMLElement;
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    // The raw words stay out of the message; the copy carries them.
    expect(within(alert).queryByText(/gomfeed-tunnel/)).toBeNull();
    fireEvent.click(within(alert).getByRole('button', { name: en.actions.copyDetails }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(String(writeText.mock.calls[0]![0])).toMatch(/SHARE_BROKEN[\s\S]*gomfeed-tunnel: not found/);
    expect(bridge.openLink).not.toHaveBeenCalled();
  });

  it('signs out of Tailscale after saying what it changes, and offers it no more', async () => {
    const shares: ShareState[] = [{ ...SHARE_ON, signedIn: true }, SHARE_OFF];
    const bridge = fakeBridge({
      shareState: vi.fn(async () => (shares.length > 1 ? shares.shift() : shares[0]) as ShareState),
    });
    renderTab(bridge);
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
    const bridge = fakeBridge({
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_ON, signedIn: true })),
    });
    const { unmount } = renderTab(bridge);
    fireEvent.click(await screen.findByRole('button', { name: en.server.share.signOut }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: en.server.share.cancel }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(bridge.shareSignOut).not.toHaveBeenCalled();
    unmount();

    const turning = fakeBridge({
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_OFF, step: 'working', pending: true, signedIn: true })),
    });
    renderTab(turning);
    expect((await screen.findByRole('button', { name: en.server.share.signOut })).hasAttribute('disabled')).toBe(true);
  });

  it('holds every other share button while signing out, and retries a failed sign-out', async () => {
    let finish = () => {};
    const signOut = vi
      .fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))
      .mockRejectedValueOnce({ code: 'BUSY', key: 'busy', action: 'retry', detail: '' } satisfies UiError)
      .mockResolvedValue(undefined);
    const bridge = fakeBridge({
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_ON, signedIn: true })),
      shareSignOut: signOut,
    });
    renderTab(bridge);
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
    const bridge = fakeBridge({
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_ON, step: 'lost', hasLink: true })),
    });
    renderTab(bridge);
    fireEvent.click(await screen.findByRole('button', { name: en.server.share.openPage }));
    expect(bridge.openLink).toHaveBeenCalledWith('shareLink');
  });

  it('waits for the approval with its page one click away, and cancels the wait', async () => {
    const bridge = fakeBridge({
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_OFF, step: 'approve', hasLink: true })),
    });
    renderTab(bridge);
    expect(await screen.findByText(en.server.share.approve)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.server.share.openPage }));
    expect(bridge.openLink).toHaveBeenCalledWith('shareLink');
    fireEvent.click(screen.getByRole('button', { name: en.server.share.cancel }));
    await waitFor(() => expect(bridge.shareOff).toHaveBeenCalledTimes(1));
  });

  it('warns before the Tailscale key expires', async () => {
    const bridge = fakeBridge({
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_ON, keyDays: 5 })),
    });
    renderTab(bridge);
    expect(await screen.findByText(fill(en.server.share.keyDays, { days: 5 }))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.server.share.openMachines }));
    expect(bridge.openLink).toHaveBeenCalledWith('tailscaleAdmin');
  });

  it('says sharing stopped working, and tries again from the message', async () => {
    const lost: UiError = { code: 'SHARE_LOST', key: 'serverShareLost', action: 'retry', detail: 'funnel is off' };
    const bridge = fakeBridge({
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_ON, step: 'lost', error: lost })),
    });
    renderTab(bridge);
    expect(await screen.findByText(en.errors.serverShareLost)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.actions.retry }));
    await waitFor(() => expect(bridge.shareOn).toHaveBeenCalledTimes(1));
  });

  it('offers a retry when the reason sharing stopped is only in the logs', async () => {
    const down: UiError = { code: 'TAILSCALE', key: 'serverTailscale', action: 'copyDetails', detail: 'tailscale status failed' };
    const bridge = fakeBridge({
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_ON, step: 'lost', error: down })),
    });
    renderTab(bridge);
    fireEvent.click(await screen.findByRole('button', { name: en.server.share.retry }));
    await waitFor(() => expect(bridge.shareOn).toHaveBeenCalledTimes(1));
  });

  it('offers to cancel, not to start again, a sign-in begun before the window opened', async () => {
    const bridge = fakeBridge({
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_OFF, step: 'login', hasLink: true, pending: true })),
    });
    renderTab(bridge);
    fireEvent.click(await screen.findByRole('button', { name: en.server.share.cancel }));
    await waitFor(() => expect(bridge.shareOff).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', { name: en.server.share.retry })).toBeNull();
  });
});

describe("the Tailscale account sharing runs under", () => {
  it('names the account, the computer and the day its key expires', async () => {
    const bridge = fakeBridge({
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_ON, signedIn: true, node: NODE })),
    });
    renderTab(bridge);
    expect(await screen.findByText('someone@example.com')).toBeTruthy();
    expect(accountValue(A.account)).toBe('someone@example.com');
    expect(accountValue(A.machine)).toBe('gomfeed');
    expect(accountValue(A.keyExpiry)).toBe(keyExpiryText(NODE, 'en', A));
    expect(accountValue(A.keyExpiry)).toMatch(/2027/);
    fireEvent.click(screen.getByRole('button', { name: A.machines }));
    expect(bridge.openLink).toHaveBeenCalledWith('tailscaleAdmin');
  });

  it('shows a dash for the account an older tunnel does not report', async () => {
    const bridge = fakeBridge({
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_ON, signedIn: true, node: { ...NODE, account: null } })),
    });
    renderTab(bridge);
    expect(await screen.findByText('gomfeed')).toBeTruthy();
    expect(accountValue(A.account)).toBe(A.unknown);
    expect(screen.queryByText('someone@example.com')).toBeNull();
  });

  it('reads a computer missing from an older app as unknown', async () => {
    const { node: _, ...old } = { ...SHARE_ON, signedIn: true };
    const bridge = fakeBridge({ shareState: vi.fn(async () => old as ShareState) });
    renderTab(bridge);
    expect(await screen.findByText(A.account, { selector: 'dt' })).toBeTruthy();
    expect(accountValue(A.account)).toBe(A.unknown);
    expect(accountValue(A.machine)).toBe(A.unknown);
    expect(accountValue(A.keyExpiry)).toBe(A.unknown);
  });

  it('says a key that never expires does not', async () => {
    const bridge = fakeBridge({
      shareState: vi.fn(async (): Promise<ShareState> => ({ ...SHARE_ON, signedIn: true, node: { ...NODE, keyExpiry: null } })),
    });
    renderTab(bridge);
    expect(await screen.findByText(A.never)).toBeTruthy();
  });

  it('says no account is signed in yet', async () => {
    renderTab(fakeBridge());
    expect(await screen.findByText(A.signedOut)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.server.share.signOut })).toBeNull();
  });

  it('saves whether sharing turns back on when the app opens', async () => {
    const onPrefs = vi.fn();
    renderTab(fakeBridge(), { onPrefs });
    const choice = await screen.findByRole('switch', { name: A.shareOnStart });
    expect(choice.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(choice);
    expect(onPrefs).toHaveBeenCalledWith({ shareOnStart: false });
  });

  it('holds the start-up choice until the choices are read', async () => {
    renderTab(fakeBridge(), { prefs: null });
    const choice = await screen.findByRole('switch', { name: A.shareOnStart });
    expect(choice.hasAttribute('data-disabled')).toBe(true);
  });
});
