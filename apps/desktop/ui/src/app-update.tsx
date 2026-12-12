import { RefreshCwIcon, RotateCwIcon } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { asUiError, type AppUpdateState, type AppUpdateTask, type Bridge, type Lang, type UiError } from './lib/bridge';
import { copyReport, useAppVersion } from './lib/error-report';
import { errorText, fill, useStrings } from './lib/i18n';
import { formatWhen } from './control/backup-tab';
import { formatDay } from './control/update-tab';
import { Buttons, ErrorPanel, Pill } from './steps';

const CARD = 'rounded-xl bg-card ring-1 ring-border ring-inset';

/** The app's own update as the window sees it; the app reports every change, the window only asks. */
export interface AppUpdate {
  state: AppUpdateState | null;
  /** What the person asked for failed, or the app's last attempt did. */
  failure: UiError | null;
  /** True from the click until the app says what it is doing. */
  asked: boolean;
  check: () => void;
  install: () => void;
}

export function useAppUpdate(bridge: Bridge): AppUpdate {
  const [state, setState] = useState<AppUpdateState | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [asked, setAsked] = useState(false);

  const load = useCallback(async () => {
    try {
      setState(await bridge.appUpdateState());
    } catch {
      // Nothing to show yet; the next change the app reports brings the state.
    }
  }, [bridge]);

  useEffect(() => {
    void load();
    // The app sends every change, also while the window is hidden, so nothing else needs to read again.
    const sub = bridge.onAppUpdate((next) => setState(next));
    return () => void sub.then((off) => off());
  }, [bridge, load]);

  const run = (f: () => Promise<unknown>) => {
    setAsked(true);
    setError(null);
    void f()
      .catch((err: unknown) => setError(asUiError(err)))
      .finally(() => {
        setAsked(false);
        void load();
      });
  };

  return {
    state,
    failure: error ?? state?.failure ?? null,
    asked,
    check: () => run(() => bridge.appUpdateCheck()),
    // Resolves only when the install failed: on success the app closes and opens again.
    install: () => run(() => bridge.appUpdateInstall()),
  };
}

/** Whole percent of a download, or null when its size is unknown. */
function percentOf(task: AppUpdateTask | null): number | null {
  if (task?.kind !== 'downloading' || !task.total) return null;
  return Math.min(100, Math.round((task.got * 100) / task.total));
}

/**
 * The app section of the Updates tab: the app version in use and a newer one, installed only when the
 * person clicks, after which the app opens again. The server on this computer stops while it installs,
 * so the button waits while the server is busy. Release notes are plain text, never markup.
 */
export function AppUpdateCard(props: {
  update: AppUpdate;
  lang: Lang;
  /** The server runs a task or is starting: installing now would cut it off. */
  serverBusy: boolean;
  formatBytes: (bytes: number) => string;
  /** What installing does to this computer, when it is not the server's. */
  note?: string;
}) {
  const { update, lang } = props;
  const s = useStrings();
  const a = s.appUpdate;
  const id = useId();
  const data = update.state;
  if (!data) return null;

  const task = data.task;
  const working = update.asked || task !== null;
  const found = data.available;
  const failure = update.failure;
  const percent = percentOf(task);
  const checkedLine = data.checkedAt ? fill(a.checkedLine, { when: formatWhen(data.checkedAt, lang) }) : a.autoLine;
  const retry = () => (found ? update.install() : update.check());
  const [before = '', after = ''] = a.title.split('{version}');

  return (
    <section aria-labelledby={`${id}-app`} className={`${CARD} flex flex-col`}>
      <div className="flex flex-wrap items-center gap-4 px-4 py-3.5">
        <div className="min-w-0 flex-1">
          <h2 id={`${id}-app`} className="text-h2 font-semibold tracking-tight">
            {before}
            <span className="font-mono tabular-nums">{data.current}</span>
            {after}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground tabular-nums">{checkedLine}</p>
        </div>
        <Button variant="outline" disabled={working} onClick={update.check}>
          {task?.kind === 'checking' ? <Spinner data-icon="inline-start" aria-hidden /> : <RefreshCwIcon data-icon="inline-start" aria-hidden />}
          {a.check}
        </Button>
      </div>

      <div aria-live="polite" className="flex flex-col gap-3 border-t border-subtle px-4 py-3.5">
        {failure && <ErrorPanel error={failure} disabled={working} onAction={retry} />}
        {task?.kind === 'checking' && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner aria-hidden />
            {a.checking}
          </p>
        )}
        {task?.kind === 'downloading' && (
          <div className="flex flex-col gap-2">
            <p className="flex items-center gap-2 text-sm">
              <span className="flex-1">{fill(a.downloading, { version: found?.version ?? '' })}</span>
              <span className="font-mono text-muted-foreground tabular-nums">
                {percent !== null ? `${percent}%` : props.formatBytes(task.got)}
              </span>
            </p>
            <div
              role="progressbar"
              aria-label={a.downloadLabel}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent ?? undefined}
              className="h-1.5 overflow-hidden rounded-full bg-muted"
            >
              <span
                className={`block h-full rounded-full bg-primary transition-[width] duration-200 ${percent === null ? 'animate-pulse' : ''}`}
                style={{ width: `${percent ?? 100}%` }}
              />
            </div>
          </div>
        )}
        {task?.kind === 'installing' && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner aria-hidden />
            {a.installing}
          </p>
        )}
        {!task && !found && !failure && data.checkedAt && (
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <Pill tone="ok">{a.latest}</Pill>
            <span className="text-muted-foreground">{a.latestBody}</span>
          </p>
        )}
        {!task && found && (
          <>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <Pill tone="info">{a.available}</Pill>
              <span className="font-medium">{fill(a.found, { version: found.version })}</span>
              {found.date && <span className="text-muted-foreground tabular-nums">{fill(a.published, { date: formatDay(found.date, lang) })}</span>}
            </p>
            {found.notes && (
              <div className="flex flex-col gap-1">
                <p className="text-xs text-subtle">{a.notesLabel}</p>
                {/* Plain text, as the release wrote it. */}
                <p className="selectable max-h-48 overflow-y-auto text-sm whitespace-pre-line text-muted-foreground">
                  {found.notes}
                </p>
              </div>
            )}
            <p className="text-sm text-muted-foreground">{props.serverBusy ? a.serverBusy : (props.note ?? a.serverNote)}</p>
            <Buttons>
              <span className="flex-1" />
              <Button disabled={working || props.serverBusy} onClick={update.install}>
                {update.asked ? <Spinner data-icon="inline-start" aria-hidden /> : <RotateCwIcon data-icon="inline-start" aria-hidden />}
                {a.install}
              </Button>
            </Buttons>
          </>
        )}
      </div>
    </section>
  );
}

/**
 * The member window's one line about a newer app, in the space the footer already keeps, so the steps
 * above never move. Nothing shows until a newer app is found.
 */
export function AppUpdateLine({ update }: { update: AppUpdate }) {
  const s = useStrings();
  const a = s.appUpdate;
  const version = useAppVersion();
  const data = update.state;
  const found = data?.available;
  if (!data || !found) return null;

  const task = data.task;
  const failure = update.failure;
  const percent = percentOf(task);

  if (task?.kind === 'downloading' || task?.kind === 'installing' || update.asked) {
    const text = task?.kind === 'installing' ? a.lineInstalling : a.lineDownloading;
    return (
      <span role="status" className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <Spinner className="size-3" aria-hidden />
        <span className="truncate">{fill(text, { version: found.version })}</span>
        {percent !== null && <span className="font-mono tabular-nums">{percent}%</span>}
      </span>
    );
  }
  if (failure) {
    const copies = failure.action === 'copyDetails';
    return (
      <span role="alert" className="flex min-w-0 items-center gap-1.5 text-xs text-err">
        <span className="truncate" title={errorText(s, failure.key)}>
          {errorText(s, failure.key)}
        </span>
        <Button
          variant="ghost"
          size="xs"
          onClick={() => (copies ? void copyReport({ code: failure.code, detail: failure.detail }, version) : update.install())}
        >
          {copies ? s.actions.copyDetails : s.actions.retry}
        </Button>
      </span>
    );
  }
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs">
      <Pill tone="info">{fill(a.line, { version: found.version })}</Pill>
      <Button variant="outline" size="xs" onClick={update.install}>
        {a.lineAction}
      </Button>
    </span>
  );
}
