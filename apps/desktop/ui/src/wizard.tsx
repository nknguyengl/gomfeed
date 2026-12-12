import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, MinusIcon } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { type Action, asUiError, type Bridge, type FinishResult, type Step, type UiError, type WizardState } from './lib/bridge';
import { AppUpdateLine, useAppUpdate } from './app-update';
import { AppVersionContext } from './lib/error-report';
import { fill, guessLang, STRINGS, StringsContext, type Strings } from './lib/i18n';
import { isMac } from './lib/platform';
import {
  type Busy,
  type CheckFix,
  ChromeStep,
  DoneStep,
  ErrorPanel,
  FinishStep,
  Frame,
  InstallStep,
  LoginStep,
  MovePicture,
  NetworksStep,
  Pill,
  WritesConfirm,
} from './steps';

/** The five jobs the member sees, and where each app step sits among them. */
const STEP_INDEX: Partial<Record<Step, number>> = { chrome: 0, install: 1, login: 2, networks: 3, finish: 4, done: 4 };
const ROWS = 5;
const NETWORKS_ROW = 3;
/** How long a closing row keeps its body while it folds away (the --dur-slide token). */
const FOLD_MS = 250;

/** done: finished, folded to one line. ok: the last row once Gomfeed runs (open, but checked). */
type RowState = 'todo' | 'open' | 'done' | 'skipped' | 'ok';

/**
 * The agent's setup. `onBack` goes back to the window it was opened from: the server's, or a member's
 * settings. `onDone`, once Gomfeed runs, moves a member on to the settings of this computer. `overlay`
 * says the page sits under a see-through title bar (by default, when it opened from the server's window).
 */
export function Wizard({
  bridge,
  onBack,
  onDone,
  overlay = isMac() && onBack !== undefined,
}: {
  bridge: Bridge;
  onBack?: () => void;
  onDone?: () => void;
  overlay?: boolean;
}) {
  const [state, setState] = useState<WizardState | null>(null);
  // The address a member types; it starts as the one the agent used last.
  const [address, setAddress] = useState<string | null>(null);
  const addressRef = useRef(address);
  addressRef.current = address;
  const [busy, setBusy] = useState<Busy>('checking');
  const [error, setError] = useState<UiError | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [loginWaiting, setLoginWaiting] = useState(false);
  // A ref, not state: the "window shown" listener is set up once and must read the latest choice.
  const networksSkipped = useRef(false);
  const [finished, setFinished] = useState<FinishResult | null>(null);
  const busyRef = useRef<Busy>(busy);
  busyRef.current = busy;
  const sheetRef = useRef<HTMLOListElement>(null);
  // The server role sees the app's update in its Updates tab; this window is the member's only place.
  const appUpdate = useAppUpdate(bridge);

  const refresh = useCallback(async () => {
    setBusy((b) => b ?? 'checking');
    try {
      const next = await bridge.wizardState(networksSkipped.current);
      setState(next);
      setAddress((typed) => typed ?? next.hubUrl ?? '');
    } catch (err) {
      setError(asUiError(err));
    } finally {
      setBusy((b) => (b === 'checking' ? null : b));
    }
  }, [bridge]);

  /** Runs one long action, then reads the state again. */
  const run = useCallback(
    async (kind: Exclude<Busy, null | 'checking'>, work: () => Promise<void>) => {
      if (busyRef.current && busyRef.current !== 'checking') return;
      setError(null);
      setBusy(kind);
      try {
        await work();
      } catch (err) {
        setError(asUiError(err));
      } finally {
        setBusy(null);
      }
      await refresh();
    },
    [refresh],
  );

  const install = useCallback(
    () =>
      run('install', async () => {
        setLog([]);
        await bridge.installEngine();
      }),
    [bridge, run],
  );
  const login = useCallback(
    () =>
      run('login', async () => {
        setLoginWaiting(false);
        try {
          await bridge.login(addressRef.current?.trim() || null);
        } finally {
          setLoginWaiting(false);
        }
      }),
    [bridge, run],
  );
  const finish = useCallback(
    () =>
      run('finish', async () => {
        setFinished(null);
        setFinished(await bridge.finish());
      }),
    [bridge, run],
  );

  /** Answers the tray's "turn posting on?"; the window closes once the answer is taken. */
  const answerWrites = useCallback(
    (accept: boolean) =>
      run('writes', async () => {
        await bridge.answerWrites(accept);
        void bridge.close();
      }),
    [bridge, run],
  );

  useEffect(() => {
    void refresh();
    const subs = [
      bridge.onShown(() => {
        if (!busyRef.current) void refresh();
      }),
      bridge.onInstallLog((line) => setLog((l) => [...l.slice(-199), line])),
      bridge.onLoginUrl(() => setLoginWaiting(true)),
    ];
    return () => {
      for (const sub of subs) void sub.then((off) => off());
    };
  }, [bridge, refresh]);

  // The last step checks by itself once it is reached.
  const step = state?.step;
  useEffect(() => {
    if (step === 'finish' && !finished && !busyRef.current && !error && !state?.confirmWrites) void finish();
  }, [step, finished, error, finish, state?.confirmWrites]);

  const act = (action: Action) => {
    switch (action) {
      case 'loginAgain':
        return login();
      case 'installChrome':
        return void bridge.openLink('chromeDownload');
      case 'reinstall':
        return install();
      case 'copyDetails':
        // The error panel copies the details itself.
        return;
      case 'retry':
        setError(null);
        if (state?.confirmWrites) return answerWrites(true);
        if (step === 'install') return install();
        if (step === 'login') return login();
        if (step === 'finish') return finish();
        return refresh();
    }
  };

  const s = STRINGS[state?.lang ?? guessLang(navigator.language)];
  const shownError = error ?? state?.error ?? null;
  // A cancel the member asked for is not an error: the row goes back to its button.
  const cancelled = shownError?.key === 'cancelled';
  const panelError = shownError && !cancelled && busy !== 'install' ? shownError : null;
  const blocked = panelError !== null;
  const current = step ? STEP_INDEX[step] : undefined;
  const allDone = step === 'done' || (step === 'finish' && !!finished?.started);
  const seenNetworks = state?.profileLogin?.networks ?? [];
  const skipped = networksSkipped.current && seenNetworks.length === 0;

  const rowState = (i: number): RowState => {
    if (current === undefined || i > current) return 'todo';
    if (i === current) return allDone ? 'ok' : 'open';
    return i === NETWORKS_ROW && skipped ? 'skipped' : 'done';
  };

  // After a row opens, or when the button that held the focus went away, the focus goes to the
  // open row's first button that works.
  const openIndex = current !== undefined && step !== 'moveToApplications' ? current : -1;
  useEffect(() => {
    const active = document.activeElement;
    const lost = !active || active === document.body;
    if (openIndex < 0) return;
    const row = sheetRef.current?.children[openIndex];
    if (!row || (!lost && row.contains(active))) return;
    if (!lost && !sheetRef.current?.contains(active)) return;
    row.querySelector<HTMLButtonElement>('[data-row-body] button:not(:disabled)')?.focus({ preventScroll: true });
  }, [openIndex, busy, panelError, step]);

  const close = () => void bridge.close();
  const openHub = () => void bridge.openLink('hub');

  const body = (): ReactNode => {
    if (!state) return null;
    switch (step) {
      case 'chrome':
        return <ChromeStep busy={busy} blocked={blocked} onDownload={() => void bridge.openLink('chromeDownload')} onRetry={() => void refresh()} />;
      case 'install':
        return (
          <InstallStep
            verdict={state.verdict}
            busy={busy}
            log={log}
            blocked={blocked}
            cancelled={cancelled}
            onInstall={install}
            onCancel={() => void bridge.cancel()}
          />
        );
      case 'login':
        return (
          <LoginStep
            busy={busy}
            waiting={loginWaiting}
            blocked={blocked}
            cancelled={cancelled}
            address={state.localHub ? null : (address ?? '')}
            onAddress={setAddress}
            onLogin={login}
            onReopen={() => void bridge.reopenLoginPage()}
            onCancel={() => void bridge.cancel()}
          />
        );
      case 'networks':
        return (
          <NetworksStep
            bridge={bridge}
            initial={state.profileLogin}
            busy={busy}
            blocked={blocked}
            onError={setError}
            onContinue={() => void refresh()}
            onSkip={() => {
              networksSkipped.current = true;
              void refresh();
            }}
          />
        );
      case 'finish':
        return <FinishStep busy={busy} result={finished} blocked={blocked} onRetry={finish} onFix={fix} onOpenHub={openHub} onClose={close} />;
      case 'done':
        return finished ? (
          <FinishStep busy={busy} result={finished} blocked={blocked} onRetry={finish} onFix={fix} onOpenHub={openHub} onClose={close} />
        ) : (
          <DoneStep onOpenHub={openHub} onClose={close} />
        );
      default:
        return null;
    }
  };

  const fix = (what: CheckFix) => (what === 'openProfile' ? void bridge.openProfile().catch((err: unknown) => setError(asUiError(err))) : act(what));

  const errorPanel = panelError && <ErrorPanel error={panelError} disabled={busy !== null && busy !== 'checking'} onAction={act} />;
  const confirmWrites = !!state?.confirmWrites;
  const [headline, subline] = confirmWrites ? [s.writes.title, s.writes.body] : header(s, { loading: !state, step, current, allDone, skipped });

  const openTitle = (title: string) => {
    if (step === 'chrome') return s.chrome.title;
    if (step === 'install' && (state?.verdict === 'tooOld' || state?.verdict === 'older')) return s.install.updateTitle;
    return title;
  };

  const doneResult = (i: number) =>
    [s.sheet.chromeFound, state?.engineVersion ? fill(s.sheet.engineVersion, { version: state.engineVersion }) : '', s.sheet.linked, seenNetworks.join(', '), ''][i];

  const aside = (i: number, row: RowState): ReactNode => {
    if (row === 'todo') return <span className="truncate">{s.sheet.hints[i]}</span>;
    if (row === 'skipped') return <Pill tone="warn">{s.sheet.skipped}</Pill>;
    if (row === 'done') {
      const result = doneResult(i);
      return (
        <>
          {result && <span className="truncate">{result}</span>}
          <Pill tone="ok">{s.sheet.done}</Pill>
        </>
      );
    }
    if (row === 'ok') return <Pill tone={skipped ? 'warn' : 'ok'}>{skipped ? s.sheet.missingAccounts : s.sheet.running}</Pill>;
    if (panelError || (finished && !finished.started)) return <Pill tone="err">{s.sheet.needsAction}</Pill>;
    if (busy && busy !== 'checking') return <Pill tone="info">{s.sheet.doing}</Pill>;
    return null;
  };

  return (
    <StringsContext.Provider value={s}>
      <AppVersionContext.Provider value={state?.appVersion ?? ''}>
      <Frame
        headline={headline}
        subline={subline}
        loading={!state && !shownError}
        version={state?.appVersion ?? null}
        overlay={overlay}
        notice={onBack === undefined && <AppUpdateLine update={appUpdate} />}
      >
          {step === 'moveToApplications' ? (
            <div className="mt-4 flex flex-col gap-4">
              <MovePicture />
              {errorPanel}
              <div className="flex">
                <Button variant="outline" onClick={close}>
                  {s.app.close}
                </Button>
              </div>
            </div>
          ) : confirmWrites ? (
            <div className="mt-4 flex flex-col gap-4">
              {errorPanel}
              <WritesConfirm busy={busy} blocked={blocked} onAnswer={(accept) => void answerWrites(accept)} />
            </div>
          ) : !state ? (
            errorPanel && <div className="mt-4">{errorPanel}</div>
          ) : (
            <ol
              ref={sheetRef}
              aria-label={s.app.title}
              className="mt-4 min-h-0 overflow-hidden rounded-xl bg-card ring-1 ring-border ring-inset [&>li+li]:border-t [&>li+li]:border-subtle"
            >
              {s.sheet.rows.map((title, i) => {
                const row = rowState(i);
                const open = row === 'open' || row === 'ok';
                return (
                  <Row key={title} index={i} state={row} title={open ? openTitle(title) : title} aside={aside(i, row)}>
                    {open && (
                      <>
                        {body()}
                        {errorPanel}
                      </>
                    )}
                  </Row>
                );
              })}
            </ol>
          )}
          {onBack ? (
            <div className="mt-4 flex">
              <Button variant="outline" disabled={busy !== null && busy !== 'checking'} onClick={onBack}>
                <ArrowLeftIcon aria-hidden />
                {s.app.back}
              </Button>
            </div>
          ) : (
            onDone &&
            allDone &&
            !confirmWrites && (
              <div className="mt-4 flex">
                <Button variant="outline" disabled={busy !== null && busy !== 'checking'} onClick={onDone}>
                  {s.member.toControls}
                  <ArrowRightIcon aria-hidden />
                </Button>
              </div>
            )
          )}
      </Frame>
      </AppVersionContext.Provider>
    </StringsContext.Provider>
  );
}

/** The headline and the line under it: what is left, or that Gomfeed is set up. */
function header(
  s: Strings,
  at: { loading: boolean; step: Step | undefined; current: number | undefined; allDone: boolean; skipped: boolean },
): [string, string] {
  if (at.loading) return [s.app.working, s.app.subtitle];
  if (at.step === 'moveToApplications') return [s.move.title, s.move.body];
  if (at.allDone) return at.skipped ? [s.sheet.skippedTitle, s.sheet.skippedBody] : [s.sheet.runningTitle, s.sheet.runningBody];
  const done = at.current ?? 0;
  return [fill(s.sheet.left, { n: ROWS - done }), done ? fill(s.sheet.progress, { n: done }) : s.app.subtitle];
}

const MARKS: Record<RowState, string> = {
  todo: 'text-muted-foreground ring-1 ring-border-hover ring-inset',
  open: 'bg-primary text-primary-foreground',
  done: 'bg-ok-bg text-ok',
  ok: 'bg-ok-bg text-ok',
  skipped: 'bg-warn-bg text-warn',
};

/**
 * One job of the sheet. Only the open row has a body; a row that closes keeps the body it had
 * while it folds away, so the fold shows the content shrinking rather than an empty box.
 */
function Row({ index, state, title, aside, children }: { index: number; state: RowState; title: string; aside: ReactNode; children: ReactNode }) {
  const open = state === 'open' || state === 'ok';
  const [wasOpen, setWasOpen] = useState(open);
  const [folding, setFolding] = useState(false);
  const last = useRef<ReactNode>(null);
  if (open) last.current = children;
  if (open !== wasOpen) {
    setWasOpen(open);
    setFolding(!open);
  }
  useEffect(() => {
    if (!folding) return;
    const timer = window.setTimeout(() => setFolding(false), FOLD_MS);
    return () => window.clearTimeout(timer);
  }, [folding]);
  const content = open ? children : folding ? last.current : null;

  return (
    <li
      aria-current={open ? 'step' : undefined}
      data-state={state}
      className={cn('transition-colors duration-250 ease-(--ease) motion-reduce:transition-none', open && 'bg-[var(--brand-subtle)]')}
    >
      <div className={cn('flex items-center gap-3 px-4', open ? 'min-h-12' : 'min-h-11')}>
        <span
          className={cn(
            'grid size-6 flex-none place-items-center rounded-full text-xs font-medium tabular-nums transition-colors duration-250 ease-(--ease) motion-reduce:transition-none',
            MARKS[state],
          )}
        >
          {state === 'done' || state === 'ok' ? (
            <CheckIcon className="size-3.5 stroke-[2.5]" aria-hidden />
          ) : state === 'skipped' ? (
            <MinusIcon className="size-3.5 stroke-[2.5]" aria-hidden />
          ) : (
            index + 1
          )}
        </span>
        {open ? (
          <h2 className="min-w-0 flex-1 truncate text-h2 font-semibold tracking-tight">{title}</h2>
        ) : (
          <span className={cn('min-w-0 flex-1 truncate font-medium', state === 'todo' && 'text-[var(--text-secondary)]')}>{title}</span>
        )}
        <span className="flex max-w-[62%] flex-none items-center gap-2.5 text-sm whitespace-nowrap text-muted-foreground">{aside}</span>
      </div>
      <div
        data-open={open ? '' : undefined}
        className="grid grid-rows-[0fr] opacity-0 transition-[grid-template-rows,opacity] duration-250 ease-(--ease) data-open:grid-rows-[1fr] data-open:opacity-100 motion-reduce:transition-none"
      >
        <div className="min-h-0 overflow-hidden" inert={!open}>
          {content && (
            <div data-row-body className="flex flex-col gap-3 pr-4 pb-4 pl-13">
              {content}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}
