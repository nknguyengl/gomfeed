import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../ui/i18n/en.json';
import type { Bridge, ServerState, UiError, WindowState, WizardState } from '../ui/src/lib/bridge';
import { fill } from '../ui/src/lib/i18n';
import { Root } from '../ui/src/root';
import { formatBytes, SERVER_POLL_MS } from '../ui/src/server';

afterEach(cleanup);

const RUNNING: ServerState = {
  status: { phase: 'running', postgres: 'up', hub: 'up', web: 'up', url: 'http://127.0.0.1:51234', awake: false },
  starting: false,
  step: null,
  error: null,
  dataBytes: 1_234_000_000,
};

function server(over: Partial<ServerState>, status: Partial<ServerState['status']> = {}): ServerState {
  return { ...RUNNING, ...over, status: { ...RUNNING.status, ...status } };
}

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

describe('choosing what this computer is for', () => {
  it('asks a new computer, then shows the server getting ready', async () => {
    const { bridge } = fakeBridge({}, [server({ starting: true }, { phase: 'stopped', postgres: 'stopped', hub: 'stopped', web: 'stopped', url: null })]);
    render(<Root bridge={bridge} />);
    expect(await screen.findByText(en.role.title)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.role.serverButton }));
    expect(bridge.chooseRole).toHaveBeenCalledWith('server');
    expect(await screen.findByText(en.server.startingTitle, { selector: 'h1' })).toBeTruthy();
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
    for (const name of Object.values(en.server.services)) expect(screen.getByText(name)).toBeTruthy();
    expect(screen.getAllByText(en.server.health.up)).toHaveLength(3);
    expect(screen.getByText('http://127.0.0.1:51234')).toBeTruthy();
    expect(screen.getByText('1.2 GB')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.server.open }));
    expect(bridge.openLink).toHaveBeenCalledWith('hub');
  });

  it('sets up collecting on this computer from the running server, and comes back', async () => {
    const { bridge } = fakeBridge({ screen: 'server' }, [RUNNING]);
    render(<Root bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.server.collectButton }));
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

  it('writes sizes the way each language reads them', () => {
    expect(formatBytes(1_234_000_000, 'vi')).toBe('1,2 GB');
    expect(formatBytes(1_234_000_000, 'en')).toBe('1.2 GB');
    expect(formatBytes(340_400_000, 'en')).toBe('340 MB');
  });
});
