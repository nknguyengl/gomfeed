import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../ui/i18n/en.json';
import vi_ from '../ui/i18n/vi.json';
import type { AppUpdateState, Bridge, FinishResult, ProfileLogin, Step, WizardState } from '../ui/src/lib/bridge';
import { fill, guessLang } from '../ui/src/lib/i18n';
import { NETWORKS, NETWORKS_POLL_MS } from '../ui/src/steps';
import { Wizard } from '../ui/src/wizard';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** The app's own update, before any check. */
const APP_UPDATE: AppUpdateState = { current: '0.1.8', checkedAt: null, available: null, task: null, failure: null };

function state(over: Partial<WizardState>): WizardState {
  return {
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
    localHub: null,
    ...over,
  };
}

/** A bridge whose wizard_state answers come from a queue (the last one repeats) and whose events can be fired. */
function fakeBridge(states: WizardState[], over: Partial<Bridge> = {}) {
  const queue = [...states];
  const listeners: Record<string, (arg?: unknown) => void> = {};
  const on = (name: string) => async (cb: (arg?: unknown) => void) => {
    listeners[name] = cb;
    return () => delete listeners[name];
  };
  const bridge = {
    wizardState: vi.fn(async () => (queue.length > 1 ? queue.shift() : queue[0]) as WizardState),
    installEngine: vi.fn(async () => {}),
    login: vi.fn(async () => {}),
    reopenLoginPage: vi.fn(async () => true),
    cancel: vi.fn(async () => true),
    openProfile: vi.fn(async () => {}),
    profileStatus: vi.fn(async (): Promise<ProfileLogin | null> => null),
    finish: vi.fn(async (): Promise<FinishResult> => ({ checks: [], started: true })),
    answerWrites: vi.fn(async () => {}),
    openLink: vi.fn(async () => true),
    onInstallLog: on('install-log'),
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

function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v)]));
  return typeof value;
}

describe('strings', () => {
  it('Vietnamese and English have the same keys', () => {
    expect(shape(en)).toEqual(shape(vi_));
  });

  it('the window guesses Vietnamese only for a Vietnamese system', () => {
    expect(guessLang('vi-VN')).toBe('vi');
    expect(guessLang('en-US')).toBe('en');
    expect(guessLang(undefined)).toBe('en');
  });

  it('both languages name and hint all five rows', () => {
    for (const lang of [en, vi_]) {
      expect(lang.sheet.rows).toHaveLength(5);
      expect(lang.sheet.hints).toHaveLength(5);
    }
  });
});

describe('wizard', () => {
  it('installs, then moves on to the step the app reports', async () => {
    const { bridge, fire } = fakeBridge([state({ step: 'install' }), state({ step: 'login', verdict: 'current' })]);
    let finishInstall!: () => void;
    vi.mocked(bridge.installEngine).mockImplementation(() => new Promise<void>((r) => (finishInstall = r)));
    render(<Wizard bridge={bridge} />);

    fireEvent.click(await screen.findByRole('button', { name: en.install.start }));
    expect(await screen.findByText(en.install.running)).toBeTruthy();
    act(() => fire('install-log', 'downloading gomfeed 0.2.0'));
    fireEvent.click(screen.getByRole('button', { name: en.app.showLog }));
    expect(await screen.findByText('downloading gomfeed 0.2.0')).toBeTruthy();

    await act(async () => finishInstall());
    expect(await screen.findByRole('heading', { level: 2, name: en.sheet.rows[2] })).toBeTruthy();
    expect(bridge.installEngine).toHaveBeenCalledOnce();
  });

  it('tells the member about a newer app in one line at the foot', async () => {
    const found: AppUpdateState = { ...APP_UPDATE, available: { version: '0.1.9', notes: null, date: null } };
    const { bridge } = fakeBridge([state({ step: 'install' })], { appUpdateState: vi.fn(async () => found) });
    render(<Wizard bridge={bridge} />);
    expect(await screen.findByText(fill(en.appUpdate.line, { version: '0.1.9' }))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.appUpdate.lineAction }));
    expect(bridge.appUpdateInstall).toHaveBeenCalledOnce();
  });

  it('leaves the app update to the Updates tab when opened from the server window', async () => {
    const found: AppUpdateState = { ...APP_UPDATE, available: { version: '0.1.9', notes: null, date: null } };
    const { bridge } = fakeBridge([state({ step: 'install' })], { appUpdateState: vi.fn(async () => found) });
    render(<Wizard bridge={bridge} onBack={() => {}} />);
    await screen.findByRole('button', { name: en.install.start });
    await waitFor(() => expect(bridge.appUpdateState).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: en.appUpdate.lineAction })).toBeNull();
  });

  it('offers the update wording when the engine is too old', async () => {
    const { bridge } = fakeBridge([state({ step: 'install', verdict: 'tooOld' })]);
    render(<Wizard bridge={bridge} />);
    expect(await screen.findByRole('button', { name: en.install.update })).toBeTruthy();
    expect(screen.getByText(en.install.updateBody)).toBeTruthy();
  });

  it('shows a failed install as one message with its action, the details folded', async () => {
    const { bridge } = fakeBridge([state({ step: 'install' })], {
      installEngine: vi.fn(async () => {
        throw { code: 'INSTALL_FAILED', key: 'download', action: 'retry', detail: 'curl: (6) could not resolve host' };
      }),
    });
    render(<Wizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.install.start }));
    expect(await screen.findByText(en.errors.download)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: en.actions.retry }));
    await waitFor(() => expect(bridge.installEngine).toHaveBeenCalledTimes(2));
  });

  it('a failed install folds its log under the error alone, with one details button', async () => {
    let log: (line: string) => void = () => {};
    const { bridge, fire } = fakeBridge([state({ step: 'install' })], {
      installEngine: vi.fn(async () => {
        log('Downloading gomfeed');
        throw { code: 'INSTALL_FAILED', key: 'download', action: 'retry', detail: 'Downloading gomfeed\ncurl: (6) could not resolve host' };
      }),
    });
    log = (line) => fire('install-log', line);
    render(<Wizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.install.start }));
    expect(await screen.findByText(en.errors.download)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: en.app.showLog })).toHaveLength(1);
  });

  it('a login error offers to sign in again', async () => {
    const { bridge } = fakeBridge([state({ step: 'login', verdict: 'current' })], {
      login: vi.fn(async () => {
        throw { code: 'NEED_LOGIN', key: 'needLogin', action: 'loginAgain', detail: 'no answer' };
      }),
    });
    render(<Wizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.login.start }));
    fireEvent.click(await screen.findByRole('button', { name: en.actions.loginAgain }));
    await waitFor(() => expect(bridge.login).toHaveBeenCalledTimes(2));
  });

  it('signs a member in to the address typed, starting from the one used last', async () => {
    const { bridge } = fakeBridge([state({ step: 'login', verdict: 'current', hubUrl: 'https://old.ts.net' })]);
    render(<Wizard bridge={bridge} />);
    const field = await screen.findByRole('textbox', { name: en.login.address });
    expect((field as HTMLInputElement).value).toBe('https://old.ts.net');
    fireEvent.change(field, { target: { value: '  gomfeed.tail1234.ts.net ' } });
    fireEvent.click(screen.getByRole('button', { name: en.login.start }));
    await waitFor(() => expect(bridge.login).toHaveBeenCalledWith('gomfeed.tail1234.ts.net'));
  });

  it('leaves the address to the agent when the field is empty, and says when one is needed', async () => {
    const { bridge } = fakeBridge([state({ step: 'login', verdict: 'current' })], {
      login: vi.fn(async () => {
        throw { code: 'BAD_INPUT', key: 'needAddress', action: 'retry', detail: 'no Gomfeed address is built into this agent' };
      }),
    });
    render(<Wizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.login.start }));
    await waitFor(() => expect(bridge.login).toHaveBeenCalledWith(null));
    expect(await screen.findByText(en.errors.needAddress)).toBeTruthy();
  });

  it('asks no address on the computer that runs Gomfeed', async () => {
    const { bridge } = fakeBridge([state({ step: 'login', verdict: 'current', localHub: 'http://127.0.0.1:51234' })]);
    const back = vi.fn();
    render(<Wizard bridge={bridge} onBack={back} />);
    expect(await screen.findByText(en.login.serverBody)).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.app.back }));
    expect(back).toHaveBeenCalled();
  });

  it('lets the member reopen the approval page while the login waits', async () => {
    const { bridge, fire } = fakeBridge([state({ step: 'login', verdict: 'current' })], { login: vi.fn(() => new Promise<void>(() => {})) });
    render(<Wizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.login.start }));
    const reopen = await screen.findByRole('button', { name: en.login.reopen });
    expect((reopen as HTMLButtonElement).disabled).toBe(true);
    act(() => fire('login-url'));
    expect(await screen.findByText(en.login.waiting)).toBeTruthy();
    fireEvent.click(reopen);
    expect(bridge.reopenLoginPage).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: en.app.cancel }));
    expect(bridge.cancel).toHaveBeenCalledOnce();
  });

  it('reads the profile window every few seconds on the networks step, and continues once one is seen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const networks = state({ step: 'networks', verdict: 'current', profile: 'Default', profileLogin: { name: 'Default', windowOpen: false, networks: null } });
    const { bridge } = fakeBridge([networks, state({ step: 'finish', verdict: 'current' })], {
      profileStatus: vi.fn(async () => ({ name: 'Default', windowOpen: true, networks: ['Facebook'] })),
    });
    render(<Wizard bridge={bridge} />);
    const next = await screen.findByRole('button', { name: en.app.continue });
    expect((next as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText(en.networks.unknown)).toHaveLength(NETWORKS.length);

    await act(() => vi.advanceTimersByTimeAsync(NETWORKS_POLL_MS));
    expect(screen.getByText(en.networks.seen)).toBeTruthy();
    expect(screen.getAllByText(en.networks.notSeen)).toHaveLength(NETWORKS.length - 1);
    expect((next as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(next);
    expect(await screen.findByText(en.finish.ok)).toBeTruthy();
  });

  it('skipping the networks warns first, then asks the app to move on without them', async () => {
    const { bridge } = fakeBridge([state({ step: 'networks', verdict: 'current' })]);
    render(<Wizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.networks.skip }));
    expect(screen.getByText(en.networks.skipWarning)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.networks.confirmSkip }));
    await waitFor(() => expect(bridge.wizardState).toHaveBeenLastCalledWith(true));
  });

  it('the last step checks by itself and lists what failed', async () => {
    const { bridge } = fakeBridge([state({ step: 'finish', verdict: 'current' })], {
      finish: vi.fn(async () => ({
        checks: [
          { name: 'hub', status: 'fail' as const, detail: 'gomfeed.example.com did not answer' },
          { name: 'chrome', status: 'warn' as const, detail: 'Chrome 120 is old' },
        ],
        started: false,
      })),
    });
    render(<Wizard bridge={bridge} />);
    expect(await screen.findByText(en.finish.failed)).toBeTruthy();
    // Each check in plain words, with its fix where the app has one; the raw words stay folded.
    expect(screen.getByText(en.finish.checks.hub.fail)).toBeTruthy();
    expect(screen.getByText(en.finish.checks.chrome.warn)).toBeTruthy();
    expect(screen.queryByText(/gomfeed.example.com did not answer/)).toBeNull();
    expect(screen.queryByText(/Chrome 120 is old/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.actions.installChrome }));
    expect(bridge.openLink).toHaveBeenCalledWith('chromeDownload');
    fireEvent.click(screen.getAllByRole('button', { name: en.app.showLog })[0]!);
    expect(await screen.findByText(/gomfeed.example.com did not answer/)).toBeTruthy();
    expect(screen.queryByText(/Chrome 120 is old/)).toBeNull();
    expect(bridge.finish).toHaveBeenCalledOnce();
  });

  it('a check the app does not know yet still reads as a sentence', async () => {
    const { bridge } = fakeBridge([state({ step: 'finish', verdict: 'current' })], {
      finish: vi.fn(async () => ({ checks: [{ name: 'disk', status: 'fail' as const, detail: 'ENOSPC' }], started: false })),
    });
    render(<Wizard bridge={bridge} />);
    expect(await screen.findByText(en.finish.checks.other.fail)).toBeTruthy();
    expect(screen.queryByText(/ENOSPC/)).toBeNull();
  });

  it('an error the member cannot fix shows one sentence and copies what went wrong for whoever helps', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { bridge } = fakeBridge([state({ step: 'install' })], {
      installEngine: vi.fn(async () => {
        throw { code: 'INTERNAL', key: 'internal', action: 'copyDetails', detail: 'thread main panicked at state.rs' };
      }),
    });
    render(<Wizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.install.start }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(en.errors.internal);
    // The detail is not in the page until "Details" is opened.
    expect(screen.queryByText(/panicked/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.actions.copyDetails }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = writeText.mock.calls[0]![0];
    expect(copied).toContain('INTERNAL');
    expect(copied).toContain('thread main panicked at state.rs');
    expect(copied).toContain('Gomfeed 0.2.0');
    expect(await screen.findByRole('button', { name: en.app.copied })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.app.showLog }));
    expect(await screen.findByText(/panicked/)).toBeTruthy();
    // The copy button is not offered twice once the details are open.
    expect(screen.getAllByRole('button', { name: new RegExp(`^(${en.actions.copyDetails}|${en.app.copied})$`) })).toHaveLength(1);
  });

  it('says so when the computer refuses the copy', async () => {
    const writeText = vi.fn(async (_text: string) => Promise.reject(new Error('denied')));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { bridge } = fakeBridge([state({ step: 'install' })], {
      installEngine: vi.fn(async () => {
        throw { code: 'INTERNAL', key: 'internal', action: 'copyDetails', detail: 'x' };
      }),
    });
    render(<Wizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.install.start }));
    fireEvent.click(await screen.findByRole('button', { name: en.actions.copyDetails }));
    expect(await screen.findByRole('button', { name: en.app.copyFailed })).toBeTruthy();
  });

  it('asks only to be moved to Applications when run from the disk image', async () => {
    const { bridge } = fakeBridge([state({ step: 'moveToApplications' })]);
    render(<Wizard bridge={bridge} />);
    expect(await screen.findByRole('heading', { name: en.move.title })).toBeTruthy();
    expect(screen.queryByRole('list', { name: en.app.title })).toBeNull();
  });

  it('speaks the language the app reports', async () => {
    const { bridge } = fakeBridge([state({ step: 'chrome', lang: 'vi' })]);
    render(<Wizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: vi_.chrome.download }));
    expect(bridge.openLink).toHaveBeenCalledWith('chromeDownload');
  });

  it('reads the state again each time the window is shown', async () => {
    const { bridge, fire } = fakeBridge([state({ step: 'done', verdict: 'current', running: true })]);
    render(<Wizard bridge={bridge} />);
    await screen.findByText(en.finish.ok);
    const before = vi.mocked(bridge.wizardState).mock.calls.length;
    await act(async () => fire('wizard-shown'));
    expect(vi.mocked(bridge.wizardState).mock.calls.length).toBe(before + 1);
  });
});

/** The sheet's rows: the open one, and how many are done. */
function sheet() {
  const rows = [...screen.getByRole('list', { name: en.app.title }).children];
  return {
    open: rows.findIndex((r) => r.getAttribute('aria-current') === 'step'),
    done: rows.filter((r) => r.getAttribute('data-state') === 'done').length,
  };
}

describe('posting comments', () => {
  const asked = () => state({ step: 'done', verdict: 'current', running: true, confirmWrites: true });

  it('asks before turning posting on, with the warning, and never turns it on by itself', async () => {
    const { bridge } = fakeBridge([asked()]);
    render(<Wizard bridge={bridge} />);
    expect(await screen.findByRole('heading', { level: 1, name: en.writes.title })).toBeTruthy();
    expect(screen.getByText(en.writes.body)).toBeTruthy();
    expect(screen.queryByRole('list', { name: en.app.title })).toBeNull();
    expect(bridge.answerWrites).not.toHaveBeenCalled();
    expect(bridge.finish).not.toHaveBeenCalled();
  });

  it('turns posting on only when the member accepts, then closes', async () => {
    const { bridge } = fakeBridge([asked(), state({ step: 'done', verdict: 'current', running: true })]);
    render(<Wizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.writes.accept }));
    await waitFor(() => expect(bridge.close).toHaveBeenCalledOnce());
    expect(bridge.answerWrites).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('cancelling answers no and closes', async () => {
    const { bridge } = fakeBridge([asked(), state({ step: 'done', verdict: 'current', running: true })]);
    render(<Wizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.app.cancel }));
    await waitFor(() => expect(bridge.close).toHaveBeenCalledOnce());
    expect(bridge.answerWrites).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('a failure stays on the question with its message, and the retry turns posting on again', async () => {
    const { bridge } = fakeBridge([asked()], {
      answerWrites: vi.fn(async () => {
        throw { code: 'TIMEOUT', key: 'timeout', action: 'retry', detail: 'gomfeed writes took longer than 30 s' };
      }),
    });
    render(<Wizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.writes.accept }));
    expect(await screen.findByText(en.errors.timeout)).toBeTruthy();
    expect(bridge.close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: en.actions.retry }));
    await waitFor(() => expect(bridge.answerWrites).toHaveBeenCalledTimes(2));
    expect(bridge.answerWrites).toHaveBeenLastCalledWith(true);
  });
});

describe('checklist', () => {
  const cases: [Step, number, number][] = [
    ['chrome', 0, 0],
    ['install', 1, 1],
    ['login', 2, 2],
    ['networks', 3, 3],
    ['finish', 4, 4],
    ['done', 4, 4],
  ];
  it.each(cases)('on %s, row %i is open and the rows before it are done', async (step, open, done) => {
    const { bridge } = fakeBridge([state({ step, verdict: step === 'chrome' || step === 'install' ? 'missing' : 'current' })], {
      // The last check stays pending, so the finish row is still in progress.
      finish: vi.fn(() => new Promise<FinishResult>(() => {})),
    });
    render(<Wizard bridge={bridge} />);
    await waitFor(() => expect(sheet().open).toBe(open));
    expect(sheet().done).toBe(done);
  });

  it('counts what is left, and what is done', async () => {
    const { bridge } = fakeBridge([state({ step: 'login', verdict: 'current', engineVersion: '0.1.3' })]);
    render(<Wizard bridge={bridge} />);
    expect(await screen.findByRole('heading', { level: 1, name: fill(en.sheet.left, { n: 3 }) })).toBeTruthy();
    expect(screen.getByText(fill(en.sheet.progress, { n: 2 }))).toBeTruthy();
    expect(screen.getByText(fill(en.sheet.engineVersion, { version: '0.1.3' }))).toBeTruthy();
    expect(screen.getByText(en.sheet.chromeFound)).toBeTruthy();
  });

  it('says "checking" until the first state arrives, then the first count', async () => {
    let answer!: (w: WizardState) => void;
    const { bridge } = fakeBridge([state({ step: 'install' })], { wizardState: vi.fn(() => new Promise<WizardState>((r) => (answer = r))) });
    render(<Wizard bridge={bridge} />);
    expect(screen.getByRole('heading', { level: 1, name: en.app.working })).toBeTruthy();
    await act(async () => answer(state({ step: 'install' })));
    expect(screen.getByRole('heading', { level: 1, name: fill(en.sheet.left, { n: 4 }) })).toBeTruthy();
    expect(screen.getByText(fill(en.sheet.progress, { n: 1 }))).toBeTruthy();
  });

  it('heads a finished setup as running', async () => {
    const { bridge } = fakeBridge([state({ step: 'done', verdict: 'current', running: true })]);
    render(<Wizard bridge={bridge} />);
    expect(await screen.findByRole('heading', { level: 1, name: en.sheet.runningTitle })).toBeTruthy();
    expect(screen.getByText(en.sheet.running)).toBeTruthy();
  });

  it('heads a setup that skipped the networks as installed, with the networks row marked skipped', async () => {
    const networks = state({ step: 'networks', verdict: 'current', profileLogin: { name: 'Default', windowOpen: false, networks: null } });
    const { bridge } = fakeBridge([networks, state({ step: 'done', verdict: 'current', profileLogin: { name: 'Default', windowOpen: true, networks: [] } })]);
    render(<Wizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.networks.skip }));
    fireEvent.click(screen.getByRole('button', { name: en.networks.confirmSkip }));
    expect(await screen.findByRole('heading', { level: 1, name: en.sheet.skippedTitle })).toBeTruthy();
    expect(screen.getByText(en.sheet.skipped)).toBeTruthy();
    expect(screen.getByText(en.sheet.missingAccounts)).toBeTruthy();
  });

  it('a cancelled install goes back to its button with a quiet note, no alert', async () => {
    const { bridge } = fakeBridge([state({ step: 'install' })], {
      installEngine: vi.fn(async () => {
        throw { code: 'INSTALL_FAILED', key: 'cancelled', action: 'retry', detail: '' };
      }),
    });
    render(<Wizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.install.start }));
    expect(await screen.findByText(en.errors.cancelled)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: en.install.start })).toBeTruthy();
  });

  it('an error makes its recovery the one primary button of the row', async () => {
    const { bridge } = fakeBridge([state({ step: 'install' })], {
      installEngine: vi.fn(async () => {
        throw { code: 'INSTALL_FAILED', key: 'download', action: 'retry', detail: 'curl: (6)' };
      }),
    });
    render(<Wizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.install.start }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: en.install.start })).toBeNull();
    expect(screen.getByRole('button', { name: en.actions.retry }).dataset.variant).toBe('default');
    expect(screen.getByText(en.sheet.needsAction)).toBeTruthy();
  });

  it('while Chrome is open with no account yet, it waits and "Open Chrome" steps back to outline', async () => {
    const open = state({ step: 'networks', verdict: 'current', profileLogin: { name: 'Default', windowOpen: true, networks: [] } });
    const { bridge } = fakeBridge([open]);
    render(<Wizard bridge={bridge} />);
    expect(await screen.findByText(en.networks.waiting)).toBeTruthy();
    expect(screen.getByRole('button', { name: en.networks.open }).dataset.variant).toBe('outline');
    expect(screen.getAllByText(en.networks.notSeen)).toHaveLength(NETWORKS.length);
  });

  it('while the Chrome window is closed, "Open Chrome" is the primary button', async () => {
    const closed = state({ step: 'networks', verdict: 'current', profileLogin: { name: 'Default', windowOpen: false, networks: null } });
    const { bridge } = fakeBridge([closed]);
    render(<Wizard bridge={bridge} />);
    expect((await screen.findByRole('button', { name: en.networks.open })).dataset.variant).toBe('default');
    expect(screen.getByText(en.networks.closed)).toBeTruthy();
    expect(screen.queryByText(en.networks.waiting)).toBeNull();
  });

  it('"Go back" leaves the skip warning and shows the accounts again', async () => {
    const { bridge } = fakeBridge([state({ step: 'networks', verdict: 'current' })]);
    render(<Wizard bridge={bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: en.networks.skip }));
    expect(screen.queryByRole('button', { name: en.networks.open })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.networks.back }));
    expect(screen.queryByText(en.networks.skipWarning)).toBeNull();
    expect(screen.getByRole('button', { name: en.networks.open })).toBeTruthy();
    expect(bridge.wizardState).toHaveBeenLastCalledWith(false);
  });

  it('puts the focus on the open row\'s first working button', async () => {
    const { bridge } = fakeBridge([state({ step: 'login', verdict: 'current' })]);
    render(<Wizard bridge={bridge} />);
    const start = await screen.findByRole('button', { name: en.login.start });
    await waitFor(() => expect(document.activeElement).toBe(start));
  });
});
