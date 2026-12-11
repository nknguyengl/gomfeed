import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../ui/i18n/en.json';
import type { AppUpdateState, Bridge, UiError } from '../ui/src/lib/bridge';
import { fill, StringsContext } from '../ui/src/lib/i18n';
import { AppUpdateCard, AppUpdateLine, useAppUpdate } from '../ui/src/app-update';

afterEach(cleanup);

const A = en.appUpdate;
const NONE: AppUpdateState = { current: '0.1.8', checkedAt: null, available: null, task: null, failure: null };
const FOUND: AppUpdateState = {
  ...NONE,
  checkedAt: '2026-12-11T09:00:00Z',
  available: { version: '0.1.9', notes: '<b>Bold</b> claim\nFaster start', date: '2026-12-10T00:00:00Z' },
};

/** The app update calls, with the app's change event fired by hand. */
function fakeBridge(initial: AppUpdateState, over: Partial<Bridge> = {}) {
  let send: ((state: AppUpdateState) => void) | undefined;
  const bridge = {
    appUpdateState: vi.fn(async () => initial),
    appUpdateCheck: vi.fn(async () => null),
    appUpdateInstall: vi.fn(() => new Promise<void>(() => {})),
    onAppUpdate: vi.fn(async (cb: (state: AppUpdateState) => void) => {
      send = cb;
      return () => (send = undefined);
    }),
    ...over,
    // Only the calls above are reached; a full bridge would add nothing to what these tests check.
  } as unknown as Bridge;
  return { bridge, send: (state: AppUpdateState) => act(() => send?.(state)) };
}

function Card({ bridge, serverBusy = false }: { bridge: Bridge; serverBusy?: boolean }) {
  const update = useAppUpdate(bridge);
  return <AppUpdateCard update={update} lang="en" serverBusy={serverBusy} formatBytes={(b) => `${Math.round(b / 1e6)} MB`} />;
}

function Line({ bridge }: { bridge: Bridge }) {
  return <AppUpdateLine update={useAppUpdate(bridge)} />;
}

const inEnglish = (node: React.ReactNode) => render(<StringsContext.Provider value={en}>{node}</StringsContext.Provider>);

describe('the app section of the Updates tab', () => {
  it('says the app is the latest once a check found nothing', async () => {
    const { bridge, send } = fakeBridge(NONE);
    inEnglish(<Card bridge={bridge} />);
    expect(await screen.findByText(A.autoLine)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: A.check }));
    expect(bridge.appUpdateCheck).toHaveBeenCalledOnce();
    send({ ...NONE, checkedAt: '2026-12-11T09:00:00Z' });
    expect(await screen.findByText(A.latestBody)).toBeTruthy();
  });

  it('shows a newer app with its notes as plain text and installs it on click', async () => {
    const { bridge } = fakeBridge(FOUND);
    inEnglish(<Card bridge={bridge} />);
    expect(await screen.findByText(fill(A.found, { version: '0.1.9' }))).toBeTruthy();
    expect(screen.getByText(/<b>Bold<\/b> claim/)).toBeTruthy();
    expect(document.querySelector('b')).toBeNull();
    expect(screen.getByText(A.serverNote)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: A.install }));
    expect(bridge.appUpdateInstall).toHaveBeenCalledOnce();
  });

  it('waits for the server to finish its work before installing', async () => {
    const { bridge } = fakeBridge(FOUND);
    inEnglish(<Card bridge={bridge} serverBusy />);
    expect(await screen.findByText(A.serverBusy)).toBeTruthy();
    expect(screen.getByRole('button', { name: A.install }).hasAttribute('disabled')).toBe(true);
  });

  it('shows the download, then the install, as the app reports them', async () => {
    const { bridge, send } = fakeBridge(FOUND);
    inEnglish(<Card bridge={bridge} />);
    await screen.findByText(fill(A.found, { version: '0.1.9' }));
    send({ ...FOUND, task: { kind: 'downloading', got: 30, total: 120 } });
    expect(screen.getByRole('progressbar', { name: A.downloadLabel }).getAttribute('aria-valuenow')).toBe('25');
    expect(screen.getByRole('button', { name: A.check }).hasAttribute('disabled')).toBe(true);
    send({ ...FOUND, task: { kind: 'installing' } });
    expect(screen.getByText(A.installing)).toBeTruthy();
    expect(screen.queryByRole('button', { name: A.install })).toBeNull();
  });

  it('says in plain words why the update failed and offers to try again', async () => {
    const offline: UiError = { code: 'APP_UPDATE_OFFLINE', key: 'appUpdateOffline', action: 'retry', detail: 'dns error' };
    const { bridge } = fakeBridge(FOUND, { appUpdateInstall: vi.fn(async () => Promise.reject(offline)) });
    inEnglish(<Card bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: A.install }));
    expect(await screen.findByText(en.errors.appUpdateOffline)).toBeTruthy();
    expect(screen.queryByText(/dns error/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.actions.retry }));
    await waitFor(() => expect(bridge.appUpdateInstall).toHaveBeenCalledTimes(2));
  });
});

describe("the member window's update line", () => {
  it('stays hidden until a newer app is found', async () => {
    const { bridge, send } = fakeBridge(NONE);
    inEnglish(<Line bridge={bridge} />);
    await waitFor(() => expect(bridge.appUpdateState).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: A.lineAction })).toBeNull();
    send(FOUND);
    expect(screen.getByText(fill(A.line, { version: '0.1.9' }))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: A.lineAction }));
    expect(bridge.appUpdateInstall).toHaveBeenCalledOnce();
  });

  it('follows the download, and a failure keeps a way to copy what went wrong', async () => {
    const { bridge, send } = fakeBridge(FOUND);
    inEnglish(<Line bridge={bridge} />);
    await screen.findByRole('button', { name: A.lineAction });
    send({ ...FOUND, task: { kind: 'downloading', got: 50, total: 100 } });
    expect(screen.getByText('50%')).toBeTruthy();
    const failure: UiError = { code: 'APP_UPDATE_BAD_FILE', key: 'appUpdateBadFile', action: 'copyDetails', detail: 'signature mismatch' };
    send({ ...FOUND, failure });
    expect(screen.getByText(en.errors.appUpdateBadFile)).toBeTruthy();
    expect(screen.getByRole('button', { name: en.actions.copyDetails })).toBeTruthy();
  });
});
