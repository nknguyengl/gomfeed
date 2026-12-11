import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../ui/i18n/en.json';
import type { Available, Bridge, ServerPrefs, ServerStep, UiError, UpdateState } from '../ui/src/lib/bridge';
import { fill, StringsContext } from '../ui/src/lib/i18n';
import { UpdateTab } from '../ui/src/control/update-tab';

afterEach(cleanup);

const U = en.server.update;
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
const STATE: UpdateState = {
  version: '1.4.2',
  builtFor: '1.4.2',
  available: null,
  downloaded: null,
  installOnQuit: null,
  checkedAt: null,
  appTooOld: null,
  task: null,
  failure: null,
  lowDisk: false,
  history: [{ version: '1.4.2', at: '2026-12-02T08:00:00Z', change: 'firstInstall', from: null }],
};
const NEWER: Available = {
  version: '1.5.0',
  notes: '<b>Bold</b> claim\nFixes the schedule',
  publishedAt: '2026-12-08T00:00:00Z',
  bytes: 86_000_000,
};

/** The calls the update tab makes; the window's other calls stay out of these tests. */
function fakeBridge(states: UpdateState[], over: Partial<Bridge> = {}) {
  const queue = [...states];
  return {
    updateState: vi.fn(async () => (queue.length > 1 ? queue.shift() : queue[0]) as UpdateState),
    checkForUpdate: vi.fn(async () => null),
    downloadUpdate: vi.fn(async () => '1.5.0'),
    installUpdate: vi.fn(async () => ({ outcome: 'updated' as const, version: '1.5.0' })),
    installUpdateOnQuit: vi.fn(async () => {}),
    openLink: vi.fn(async () => true),
    ...over,
    // The tab reaches only the calls above; a full bridge would add nothing to what these tests check.
  } as unknown as Bridge;
}

function renderTab(
  bridge: Bridge,
  props: { prefs?: ServerPrefs; step?: ServerStep | null; onPrefs?: (patch: Partial<ServerPrefs>) => Promise<void> } = {},
) {
  return render(
    <StringsContext.Provider value={en}>
      <UpdateTab
        bridge={bridge}
        lang="en"
        reload=""
        step={props.step ?? null}
        prefs={props.prefs ?? PREFS}
        saving={false}
        onPrefs={props.onPrefs ?? (async () => {})}
        formatBytes={(b) => `${Math.round(b / 1e6)} MB`}
      />
    </StringsContext.Provider>,
  );
}

describe('the update tab', () => {
  it('looks for a newer version only when asked, then says this one is the latest', async () => {
    const bridge = fakeBridge([STATE, { ...STATE, checkedAt: '2026-12-10T09:12:00Z' }]);
    renderTab(bridge);
    expect(await screen.findByText(U.uncheckedBody)).toBeTruthy();
    expect(bridge.checkForUpdate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: U.check }));
    expect(await screen.findByText(U.latestBody)).toBeTruthy();
    expect(bridge.checkForUpdate).toHaveBeenCalledTimes(1);
  });

  it('does not call this version the latest when the check failed', async () => {
    const failure: UiError = {
      code: 'DOWNLOAD',
      key: 'DOWNLOAD',
      action: 'retry',
      detail: 'the release list at releases.gomfeed.com: status code 503',
    };
    const bridge = fakeBridge([{ ...STATE, checkedAt: '2026-12-10T09:12:00Z', failure }]);
    renderTab(bridge);
    expect(await screen.findByText(U.failedBody)).toBeTruthy();
    expect(screen.queryByText(U.latestBody)).toBeNull();
    expect(screen.queryByText(U.latest)).toBeNull();
  });

  it('shows a newer version with its notes as plain text, its size and date, and a backup that cannot be turned off', async () => {
    const bridge = fakeBridge([{ ...STATE, available: NEWER, checkedAt: '2026-12-10T09:12:00Z' }]);
    const { container } = renderTab(bridge);
    expect(await screen.findByText('1.5.0')).toBeTruthy();
    expect(screen.getByText(/Bold<\/b> claim/)).toBeTruthy();
    expect(container.querySelector('b')).toBeNull();
    expect(screen.getByText(/86 MB/)).toBeTruthy();
    const backup = screen.getByRole('checkbox', { name: U.backupFirst });
    expect(backup.getAttribute('aria-checked')).toBe('true');
    expect(backup.getAttribute('aria-disabled') ?? backup.hasAttribute('disabled').toString()).toBe('true');
    expect(screen.getByText(U.backupFirstNote)).toBeTruthy();
  });

  it('puts a newer version off, and shows it again when asked', async () => {
    const bridge = fakeBridge([{ ...STATE, available: NEWER }]);
    renderTab(bridge);
    fireEvent.click(await screen.findByRole('button', { name: U.later }));
    expect(screen.getByText(fill(U.laterLine, { version: '1.5.0' }))).toBeTruthy();
    expect(screen.queryByRole('button', { name: U.download })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: U.show }));
    expect(screen.getByRole('button', { name: U.download })).toBeTruthy();
  });

  it('downloads, shows the bytes, then lets the person install now or when the app quits', async () => {
    const bridge = fakeBridge([
      { ...STATE, available: NEWER },
      { ...STATE, available: NEWER, downloaded: '1.5.0' },
      { ...STATE, available: NEWER, downloaded: '1.5.0', installOnQuit: '1.5.0' },
    ]);
    const { rerender } = renderTab(bridge);
    fireEvent.click(await screen.findByRole('button', { name: U.download }));
    await waitFor(() => expect(bridge.downloadUpdate).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(U.ready)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: U.onQuit }));
    await waitFor(() => expect(bridge.installUpdateOnQuit).toHaveBeenCalledWith(true));
    expect(await screen.findByText(fill(U.onQuitSet, { version: '1.5.0' }))).toBeTruthy();
    expect(screen.getByRole('button', { name: U.onQuitCancel })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: U.installNow }));
    await waitFor(() => expect(bridge.installUpdate).toHaveBeenCalledTimes(1));
    rerender(<></>);
  });

  it('shows the download as it goes', async () => {
    const bridge = fakeBridge([{ ...STATE, available: NEWER, task: 'download' }]);
    renderTab(bridge, { step: { step: 'download', got: 43_000_000, total: 86_000_000 } });
    const bar = await screen.findByRole('progressbar', { name: U.downloadLabel });
    expect(bar.getAttribute('aria-valuenow')).toBe('50');
    expect(screen.getByText('43 MB / 86 MB')).toBeTruthy();
    expect(screen.getByRole('button', { name: U.check }).hasAttribute('disabled')).toBe(true);
  });

  it('saves the choices, and a new channel looks again on that channel', async () => {
    const onPrefs = vi.fn(async () => {});
    const bridge = fakeBridge([STATE]);
    renderTab(bridge, { onPrefs });
    fireEvent.click(await screen.findByRole('switch', { name: U.autoDownload }));
    expect(onPrefs).toHaveBeenCalledWith({ autoDownload: true });
    fireEvent.click(screen.getByRole('switch', { name: U.autoInstall }));
    expect(onPrefs).toHaveBeenCalledWith({ autoInstall: true });
    fireEvent.click(screen.getByRole('button', { name: U.channels.beta }));
    await waitFor(() => expect(onPrefs).toHaveBeenCalledWith({ channel: 'beta' }));
    await waitFor(() => expect(bridge.checkForUpdate).toHaveBeenCalledTimes(1));
  });

  it('lists the versions this computer ran, the one in use marked', async () => {
    const bridge = fakeBridge([
      {
        ...STATE,
        version: '1.5.0',
        history: [
          { version: '1.5.0', at: '2026-12-09T08:00:00Z', change: 'update', from: '1.4.2' },
          { version: '1.4.2', at: '2026-12-02T08:00:00Z', change: 'rollback', from: '1.4.3' },
          { version: '1.3.5', at: '2026-11-04T08:00:00Z', change: 'dockerImport', from: null },
        ],
      },
    ]);
    renderTab(bridge);
    expect(await screen.findByText(U.inUse)).toBeTruthy();
    expect(screen.getByText(fill(U.changes.update, { from: '1.4.2' }))).toBeTruthy();
    expect(screen.getByText(fill(U.changes.rollback, { from: '1.4.3' }))).toBeTruthy();
    expect(screen.getByText(U.changes.dockerImport)).toBeTruthy();
  });

  it('says when a newer version needs a newer app, and when the disk is almost full', async () => {
    const bridge = fakeBridge([{ ...STATE, appTooOld: '2.0.0', lowDisk: true }]);
    renderTab(bridge);
    expect(await screen.findByText(fill(en.server.appTooOld, { version: '2.0.0' }))).toBeTruthy();
    expect(screen.getByText(en.server.lowDisk)).toBeTruthy();
  });

  it('shows why a check failed', async () => {
    const bridge = fakeBridge([STATE], {
      checkForUpdate: vi.fn(async () => {
        throw { code: 'DOWNLOAD', key: 'serverDownload', action: 'retry', detail: 'offline' };
      }),
    });
    renderTab(bridge);
    fireEvent.click(await screen.findByRole('button', { name: U.check }));
    expect(await screen.findByText(en.errors.serverDownload)).toBeTruthy();
  });
});
