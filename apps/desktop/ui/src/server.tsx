import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { type Action, type Bridge, type Health, type Lang, type ServerState, type ServerStep, asUiError, type UiError } from './lib/bridge';
import { fill, STRINGS, StringsContext, type Strings } from './lib/i18n';
import { AccountsSection } from './accounts';
import { IntegrationsSection } from './integrations';
import { ServerDataSection } from './server-data';
import { ShareSection } from './share';
import { Buttons, ErrorPanel, Frame, Pill, type Tone, Working } from './steps';
import { Wizard } from './wizard';

/** The window reads the server's state this often while it is open: health changes without an event. */
export const SERVER_POLL_MS = 5000;

const HEALTH_TONES: Record<Health, Tone> = { up: 'ok', starting: 'info', down: 'err', stopped: 'off' };
const SERVICES = ['postgres', 'hub', 'web'] as const;

type View = 'loading' | 'task' | 'starting' | 'running' | 'failed' | 'stopped';

function view(state: ServerState | null): View {
  if (!state) return 'loading';
  if (state.task) return 'task';
  if (state.starting || state.status.phase === 'starting') return 'starting';
  if (state.status.phase === 'running') return 'running';
  if (state.status.phase === 'failed') return 'failed';
  return 'stopped';
}

/** Sizes as people read them: whole megabytes, gigabytes with one decimal. */
export function formatBytes(bytes: number, lang: Lang): string {
  const n = new Intl.NumberFormat(lang === 'vi' ? 'vi-VN' : 'en-US', { maximumFractionDigits: 1 });
  return bytes >= 1e9 ? `${n.format(Math.round(bytes / 1e8) / 10)} GB` : `${n.format(Math.round(bytes / 1e6))} MB`;
}

function stepText(s: Strings, step: ServerStep | null, lang: Lang): string {
  if (!step) return s.server.startingTitle;
  if (step.step === 'download') {
    const mb = (b: number) => new Intl.NumberFormat(lang === 'vi' ? 'vi-VN' : 'en-US').format(Math.round(b / 1e6));
    return fill(s.server.steps.download, { got: mb(step.got), total: mb(step.total) });
  }
  return s.server.steps[step.step];
}

/** The server role's window: the start's progress, then each part's health, the address and what it keeps. */
export function ServerView(props: { bridge: Bridge; lang: Lang; version: string; onDeleted: () => void }) {
  const { bridge, lang, version } = props;
  const s = STRINGS[lang];
  const [state, setState] = useState<ServerState | null>(null);
  const [step, setStep] = useState<ServerStep | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  // The agent's setup, opened from here: it collects on this computer for the Gomfeed it runs.
  const [collecting, setCollecting] = useState(false);
  // Counts the app's change events, so the data section reads its data again after each.
  const [changes, setChanges] = useState(0);
  // Settings saved from this window: the sections that show them read again.
  const [saves, setSaves] = useState(0);
  // One read at a time, so a slow answer never lands after a newer one; a read asked for meanwhile
  // runs once the current one ends.
  const loading = useRef(false);
  const again = useRef(false);

  const load = useCallback(async () => {
    if (loading.current) {
      again.current = true;
      return;
    }
    loading.current = true;
    do {
      again.current = false;
      try {
        const next = await bridge.serverState();
        setState(next);
        setStep(next.step);
        setError(null);
      } catch (err) {
        setError(asUiError(err));
      }
    } while (again.current);
    loading.current = false;
  }, [bridge]);

  useEffect(() => {
    void load();
    // The window lives hidden in the tray most of the time; it reads again when shown.
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, SERVER_POLL_MS);
    const subs = [bridge.onServerProgress((next) => setStep(next)), bridge.onServerChanged(() => {
        setChanges((n) => n + 1);
        void load();
      }), bridge.onShown(() => void load())];
    return () => {
      window.clearInterval(timer);
      for (const sub of subs) void sub.then((off) => off());
    };
  }, [bridge, load]);

  const startAgain = async () => {
    setError(null);
    try {
      await bridge.startServerAgain();
    } catch (err) {
      setError(asUiError(err));
    }
    await load();
  };

  const act = (action: Action) => (action === 'retry' ? void startAgain() : void bridge.openLink('logs'));

  const at = view(state);
  const shownError = error ?? (at === 'failed' ? state?.error : null) ?? null;
  const headers: Record<View, [string, string]> = {
    loading: [s.app.working, ''],
    task: [state?.task ? fill(s.server.tasks[state.task], { version: state.updateTo ?? '' }) : '', s.server.taskBody],
    starting: [s.server.startingTitle, s.server.startingBody],
    running: [s.server.runningTitle, s.server.runningBody],
    failed: [s.server.failedTitle, s.server.failedBody],
    stopped: [s.server.stoppedTitle, s.server.stoppedBody],
  };
  const [headline, subline] = headers[at];

  if (collecting) return <Wizard bridge={bridge} onBack={() => setCollecting(false)} />;

  return (
    <StringsContext.Provider value={s}>
      <Frame headline={headline} subline={subline} loading={(at === 'loading' && !error) || at === 'task'} version={version}>
        {/* A first read that failed has no state to show, only its message. */}
        {!state && error && (
          <div className="mt-4">
            <ErrorPanel error={error} disabled={false} onAction={act} />
          </div>
        )}
        {state && (
          <div className="-mx-1 mt-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1 pb-4">
            {at === 'starting' && <Working text={stepText(s, step, lang)} />}
            {/* The headline turns for upkeep; its steps read under it. */}
            {at === 'task' && step && <p className="text-muted-foreground tabular-nums">{stepText(s, step, lang)}</p>}
            {shownError && <ErrorPanel error={shownError} disabled={at === 'starting' || at === 'task'} onAction={act} />}
            <dl className="overflow-hidden rounded-xl bg-card ring-1 ring-border ring-inset [&>div+div]:border-t [&>div+div]:border-subtle">
              {SERVICES.map((name) => (
                <div key={name} className="flex min-h-11 items-center gap-3 px-4">
                  <dt className="min-w-0 flex-1 truncate font-medium">{s.server.services[name]}</dt>
                  <dd>
                    <Pill tone={HEALTH_TONES[state.status[name]]}>{s.server.health[state.status[name]]}</Pill>
                  </dd>
                </div>
              ))}
              {state.status.url && (
                <div className="flex min-h-11 items-center gap-3 px-4">
                  <dt className="flex-1 font-medium">{s.server.address}</dt>
                  <dd className="selectable truncate text-sm text-muted-foreground tabular-nums">{state.status.url}</dd>
                </div>
              )}
              {state.dataBytes !== null && (
                <div className="flex min-h-11 items-center gap-3 px-4">
                  <dt className="flex-1 font-medium">{s.server.data}</dt>
                  <dd className="text-sm text-muted-foreground tabular-nums">{formatBytes(state.dataBytes, lang)}</dd>
                </div>
              )}
            </dl>
            {at === 'running' && (
              <div className="flex items-center gap-4 rounded-xl bg-card px-4 py-3.5 ring-1 ring-border ring-inset">
                <div className="min-w-0 flex-1">
                  <h2 className="text-h2 font-semibold tracking-tight">{s.server.collectTitle}</h2>
                  <p className="mt-0.5 text-sm text-muted-foreground">{s.server.collectBody}</p>
                </div>
                <Button variant="outline" onClick={() => setCollecting(true)}>
                  {s.server.collectButton}
                </Button>
              </div>
            )}
            {at === 'running' && <ShareSection bridge={bridge} lang={lang} reload={`${state.status.phase}:${changes}`} />}
            {(at === 'running' || at === 'stopped' || at === 'failed') && (
              <IntegrationsSection
                bridge={bridge}
                lang={lang}
                running={at === 'running'}
                reload={`${state.status.phase}:${changes}:${saves}`}
                onSaved={() => setSaves((n) => n + 1)}
              />
            )}
            {at === 'running' && (
              <AccountsSection
                bridge={bridge}
                lang={lang}
                reload={`${state.status.phase}:${saves}`}
                onSaved={() => setSaves((n) => n + 1)}
              />
            )}
            {(at === 'running' || at === 'stopped' || at === 'failed') && (
              <ServerDataSection
                bridge={bridge}
                lang={lang}
                reload={`${state.status.phase}:${changes}`}
                formatBytes={(b) => formatBytes(b, lang)}
                onDeleted={props.onDeleted}
              />
            )}
            <Buttons>
              {at === 'running' && <Button onClick={() => void bridge.openLink('hub')}>{s.server.open}</Button>}
              {at === 'stopped' && <Button onClick={() => void startAgain()}>{s.server.start}</Button>}
              <Button variant="outline" onClick={() => void bridge.openLink('logs')}>
                {s.server.logs}
              </Button>
              <Button variant="ghost" onClick={() => void bridge.close()}>
                {s.app.close}
              </Button>
            </Buttons>
          </div>
        )}
      </Frame>
    </StringsContext.Provider>
  );
}
