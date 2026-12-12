import { FolderOpenIcon } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { AccountsTab } from './control/accounts-tab';
import { EnvTab } from './control/env-tab';
import { ShareTab } from './control/share-tab';
import { BackupTab } from './control/backup-tab';
import { UpdateTab } from './control/update-tab';
import { AppUpdateCard, useAppUpdate } from './app-update';
import { ControlShell, PageHead } from './control/shell';
import { HeroActions, HeroAddresses, StatusTab, useServerPrefs } from './control/status-tab';
import { type NavBadge, serverGroups, type Tab } from './control/sidebar';
import {
  type Action,
  asUiError,
  type Bridge,
  type Lang,
  type LangPref,
  QUIET_TASKS,
  type ServerState,
  type ServerStep,
  type UiError,
} from './lib/bridge';
import { AppVersionContext, toastError } from './lib/error-report';
import { fill, STRINGS, StringsContext, type Strings } from './lib/i18n';
import { ErrorPanel, Pill, type Tone, Working } from './steps';
import { Wizard } from './wizard';

/** The window reads the server's state this often while it is open: health changes without an event. */
export const SERVER_POLL_MS = 5000;

type View = 'loading' | 'task' | 'starting' | 'running' | 'failed' | 'stopped';
const STATE_TONES: Record<View, Tone> = { loading: 'off', task: 'warn', starting: 'info', running: 'ok', failed: 'err', stopped: 'off' };

function view(state: ServerState | null): View {
  if (!state) return 'loading';
  // A check, a download or a backup runs beside the server: it reads as the server's own state.
  const quiet = state.task !== null && QUIET_TASKS.includes(state.task);
  if (state.task && !quiet) return 'task';
  if ((state.starting && !quiet) || state.status.phase === 'starting') return 'starting';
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

/**
 * The server role's window: the control center, a tab per job. It reads the server's state for them all:
 * the start's progress, each part's health, the address, and what it keeps.
 */
export function ServerView(props: {
  bridge: Bridge;
  lang: Lang;
  /** The language chosen in the sidebar, and how to change it. */
  language: LangPref;
  onLanguage: (language: LangPref) => Promise<void>;
  version: string;
  onDeleted: () => void;
}) {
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
  // The copy taken before the last restore while the keys did not read what it put back. Kept here, not
  // in the backup tab, since the shell remounts a tab's content each time the tab changes.
  const [keysWarning, setKeysWarning] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('status');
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

  const openAsked = useCallback(async () => {
    if (await bridge.appUpdateTakeOpen().catch(() => false)) setTab('update');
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
      }), bridge.onShown(() => void load()),
      // The tray's update item opens this tab, where the note about the server is seen before installing.
      bridge.onAppUpdateOpen(() => void openAsked())];
    // The tray may have asked before this view listened.
    void openAsked();
    return () => {
      window.clearInterval(timer);
      for (const sub of subs) void sub.then((off) => off());
    };
  }, [bridge, load, openAsked]);

  // The switches of the status and share tabs and the hero's local network access share one saved copy.
  const prefs = useServerPrefs(bridge, s, version, () => void load());
  const appUpdate = useAppUpdate(bridge);

  const startAgain = async () => {
    setError(null);
    try {
      await bridge.startServerAgain();
    } catch (err) {
      setError(asUiError(err));
    }
    await load();
  };

  const act = (action: Action) => action === 'retry' && void startAgain();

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

  const settled = at === 'running' || at === 'stopped' || at === 'failed';
  // What each tab needs of the server; until then the tab shows the server's state instead.
  const ready: Record<Tab, boolean> = {
    status: true,
    env: settled,
    accounts: at === 'running',
    update: settled,
    backup: settled,
    share: at === 'running',
  };

  // The server's state, its progress and its failure: the status tab's card, and every tab's while busy.
  const hero = (
    <section aria-labelledby="server-state" className="flex flex-col gap-3 rounded-xl bg-card px-4 py-3.5 shadow-card">
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1">
          <h2 id="server-state" className="flex items-center gap-2 text-h2 font-semibold tracking-tight tabular-nums" aria-live="polite">
            {((at === 'loading' && !error) || at === 'task') && <Spinner aria-hidden />}
            {headline}
          </h2>
          {subline && <p className="mt-0.5 text-sm text-muted-foreground">{subline}</p>}
          {at === 'running' && state && (
            <HeroAddresses state={state} prefs={prefs.prefs} saving={prefs.saving} onLan={(on) => void prefs.change({ lanAccess: on })} />
          )}
        </div>
        {(at === 'running' || at === 'stopped') && (
          <HeroActions bridge={bridge} running={at === 'running'} onStart={() => void startAgain()} onChanged={() => void load()} />
        )}
      </div>
      {at === 'starting' && <Working text={stepText(s, step, lang)} />}
      {/* The headline turns for upkeep; its steps read under it. */}
      {at === 'task' && step && <p className="text-muted-foreground tabular-nums">{stepText(s, step, lang)}</p>}
      {shownError && <ErrorPanel error={shownError} disabled={at === 'starting' || at === 'task'} onAction={act} />}
    </section>
  );

  const reload = `${state?.status.phase}:${changes}`;
  const onSaved = () => setSaves((n) => n + 1);
  const bodies: Record<Tab, () => ReactNode> = {
    status: () =>
      state && (
        <StatusTab
          bridge={bridge}
          lang={lang}
          state={state}
          running={at === 'running'}
          prefs={prefs.prefs}
          saving={prefs.saving}
          onPrefs={(patch) => void prefs.change(patch)}
          pollMs={SERVER_POLL_MS}
          formatBytes={(b) => formatBytes(b, lang)}
          onWizard={() => setCollecting(true)}
          onChanged={() => void load()}
        />
      ),
    env: () => <EnvTab bridge={bridge} running={at === 'running'} reload={`${reload}:${saves}`} onSaved={onSaved} />,
    accounts: () => <AccountsTab bridge={bridge} reload={`${state?.status.phase}:${saves}`} onSaved={onSaved} />,
    update: () => (
      <>
      <AppUpdateCard
        update={appUpdate}
        lang={lang}
        serverBusy={state?.task != null || at === 'starting'}
        formatBytes={(b) => formatBytes(b, lang)}
      />
      <UpdateTab
        bridge={bridge}
        lang={lang}
        reload={reload}
        step={step}
        prefs={prefs.prefs}
        saving={prefs.saving}
        onPrefs={(patch) => prefs.change(patch)}
        formatBytes={(b) => formatBytes(b, lang)}
      />
      </>
    ),
    backup: () => (
      <BackupTab
        bridge={bridge}
        lang={lang}
        reload={reload}
        task={state?.task ?? null}
        working={state?.task != null || at === 'starting'}
        running={at === 'running'}
        formatBytes={(b) => formatBytes(b, lang)}
        onDeleted={props.onDeleted}
        keysWarning={keysWarning}
        onRestored={(r) => setKeysWarning(r.keys === 'unreadable' ? r.before : null)}
        onDismissKeys={() => setKeysWarning(null)}
      />
    ),
    share: () => (
      <ShareTab
        bridge={bridge}
        lang={lang}
        reload={reload}
        prefs={prefs.prefs}
        saving={prefs.saving}
        onPrefs={(patch) => void prefs.change(patch)}
      />
    ),
  };

  const head = s.control.head[tab];
  const actions =
    tab === 'status' ? (
      <Button
        variant="outline"
        onClick={() => void bridge.openLogsFolder().catch((err: unknown) => toastError(s, err, version))}
      >
        <FolderOpenIcon data-icon="inline-start" aria-hidden />
        {s.server.logs}
      </Button>
    ) : undefined;
  const badges: Partial<Record<Tab, NavBadge>> = {};
  if (state?.sharing) badges.share = { text: s.control.badge.on, tone: 'ok' };
  if (state?.updateAvailable || appUpdate.state?.available) badges.update = { text: s.control.badge.new, tone: 'info' };

  return (
    <StringsContext.Provider value={s}>
      <AppVersionContext.Provider value={version}>
      <ControlShell
        groups={serverGroups(s)}
        tab={tab}
        onTab={setTab}
        status={<Pill tone={STATE_TONES[at]}>{s.control.state[at]}</Pill>}
        badges={badges}
        version={version}
        language={props.language}
        onLanguage={props.onLanguage}
        data={state?.dataBytes != null ? formatBytes(state.dataBytes, lang) : null}
        head={<PageHead title={head.title} body={head.body} actions={actions} />}
      >
        {/* A first read that failed has no state to show, only its message. */}
        {!state && error && <ErrorPanel error={error} disabled={false} onAction={act} />}
        {state && (tab === 'status' || !ready[tab]) && hero}
        {state && ready[tab] && bodies[tab]()}
      </ControlShell>
      </AppVersionContext.Provider>
    </StringsContext.Provider>
  );
}
