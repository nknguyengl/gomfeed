import { DownloadIcon, RefreshCwIcon, RotateCwIcon } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Spinner } from '@/components/ui/spinner';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  asUiError,
  type Bridge,
  type Channel,
  type InstallEntry,
  type Lang,
  type ServerPrefs,
  type ServerStep,
  type UiError,
  type UpdateState,
} from '../lib/bridge';
import { fill, type Strings, useStrings } from '../lib/i18n';
import { formatWhen } from './backup-tab';
import { Buttons, ErrorPanel, Pill } from '../steps';
import { Logo } from './sidebar';
import { PrefSwitch } from './status-tab';

const CARD = 'rounded-xl bg-card ring-1 ring-border ring-inset';
const CHANNELS: readonly Channel[] = ['stable', 'beta'];

type Busy = null | 'check' | 'download' | 'install' | 'onQuit';
/** What the update card shows. */
type Mode = 'unchecked' | 'latest' | 'failed' | 'checking' | 'available' | 'later' | 'downloading' | 'ready';

/** `failed`: the last attempt went wrong, so nothing says this version is the latest. */
function modeOf(data: UpdateState, busy: Busy, later: string | null, failed: boolean): Mode {
  const task = data.task ?? busy;
  if (task === 'check') return 'checking';
  if (task === 'download') return 'downloading';
  if (data.downloaded) return 'ready';
  if (data.available) return data.available.version === later ? 'later' : 'available';
  if (failed) return 'failed';
  return data.checkedAt ? 'latest' : 'unchecked';
}

/** A day as people read it, without the time. */
function formatDay(iso: string, lang: Lang): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === 'vi' ? 'vi-VN' : 'en-US', { dateStyle: 'medium' }).format(date);
}

function changeText(u: Strings['server']['update'], entry: InstallEntry): string {
  return fill(u.changes[entry.change], { from: entry.from ?? '' });
}

/**
 * The update tab: the server version in use and a newer one, found, downloaded and installed only as the
 * person chooses; the choices for doing that on its own; and the versions this computer ran. A release's
 * notes are shown as plain text, never as markup.
 */
export function UpdateTab(props: {
  bridge: Bridge;
  lang: Lang;
  /** Changes when the server's state changes, so the tab reads its data again. */
  reload: string;
  /** The last step of the work running, for the download's progress. */
  step: ServerStep | null;
  prefs: ServerPrefs | null;
  saving: boolean;
  onPrefs: (patch: Partial<ServerPrefs>) => Promise<void>;
  formatBytes: (bytes: number) => string;
}) {
  const { bridge, lang, prefs } = props;
  const s = useStrings();
  const u = s.server.update;
  const id = useId();
  const [data, setData] = useState<UpdateState | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<UiError | null>(null);
  // The version the person put off: its details fold away until a newer one is found.
  const [later, setLater] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await bridge.updateState());
    } catch (err) {
      setError(asUiError(err));
    }
  }, [bridge]);

  useEffect(() => {
    void load();
  }, [load, props.reload]);

  const run = async (what: Busy, f: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await f();
    } catch (err) {
      setError(asUiError(err));
    }
    setBusy(null);
    await load();
  };

  const check = () =>
    run('check', async () => {
      await bridge.checkForUpdate();
    });
  const download = () =>
    run('download', async () => {
      await bridge.downloadUpdate();
    });
  const install = () =>
    run('install', async () => {
      const out = await bridge.installUpdate();
      if (out.outcome === 'updated') toast.success(fill(u.installed, { version: out.version }));
    });
  const onQuit = (on: boolean) =>
    run('onQuit', async () => {
      await bridge.installUpdateOnQuit(on);
    });
  const channel = async (next: Channel) => {
    if (!prefs || next === prefs.channel) return;
    await props.onPrefs({ channel: next });
    // What the other channel found says nothing about this one.
    await check();
  };

  if (!data) return error ? <ErrorPanel error={error} disabled={false} onAction={() => void load()} /> : null;

  const working = busy !== null || data.task !== null;
  const failure = error ?? data.failure;
  const mode = modeOf(data, busy, later, failure !== null);
  const version = data.version ?? data.builtFor;
  const channelName = u.channels[prefs?.channel ?? 'stable'];
  const checkedLine = data.checkedAt
    ? fill(u.channelLine, { channel: channelName, when: formatWhen(data.checkedAt, lang) })
    : fill(u.neverChecked, { channel: channelName });
  const available = data.available;
  const dl = props.step?.step === 'download' ? props.step : null;
  const percent = dl ? Math.min(100, Math.round((dl.got * 100) / Math.max(dl.total, 1))) : 0;

  return (
    <>
      {failure && (
        <ErrorPanel
          error={failure}
          disabled={working}
          onAction={(action) => (action === 'openLogs' ? void bridge.openLink('logs') : void check())}
        />
      )}

      <section aria-labelledby={`${id}-version`} className={`${CARD} flex flex-col`}>
        <div className="flex flex-wrap items-center gap-4 px-4 py-3.5">
          <Logo className="size-12" />
          <div className="min-w-0 flex-1">
            <h2 id={`${id}-version`} className="text-h2 font-semibold tracking-tight">
              Gomfeed <span className="font-mono tabular-nums">{version}</span>
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground tabular-nums">{checkedLine}</p>
          </div>
          <Button variant="outline" disabled={working} onClick={() => void check()}>
            {busy === 'check' ? <Spinner data-icon="inline-start" aria-hidden /> : <RefreshCwIcon data-icon="inline-start" aria-hidden />}
            {u.check}
          </Button>
        </div>

        <div aria-live="polite" className="flex flex-col gap-3 border-t border-subtle px-4 py-3.5">
          {mode === 'unchecked' && <p className="text-sm text-muted-foreground">{u.uncheckedBody}</p>}
          {mode === 'failed' && <p className="text-sm text-muted-foreground">{u.failedBody}</p>}
          {mode === 'latest' && (
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <Pill tone="ok">{u.latest}</Pill>
              <span className="text-muted-foreground">{u.latestBody}</span>
            </p>
          )}
          {mode === 'checking' && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner aria-hidden />
              {u.checking}
            </p>
          )}
          {mode === 'later' && available && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Pill tone="info">{u.available}</Pill>
              <span className="flex-1 text-muted-foreground">{fill(u.laterLine, { version: available.version })}</span>
              <Button variant="ghost" onClick={() => setLater(null)}>
                {u.show}
              </Button>
            </div>
          )}
          {mode === 'available' && available && (
            <>
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <Pill tone="info">{u.available}</Pill>
                <span className="font-medium">
                  {u.versionLabel}{' '}
                  <span className="font-mono tabular-nums">{available.version}</span>
                </span>
                <span className="text-muted-foreground tabular-nums">
                  {[
                    available.bytes != null ? props.formatBytes(available.bytes) : null,
                    available.publishedAt ? fill(u.published, { date: formatDay(available.publishedAt, lang) }) : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </p>
              <div className="flex flex-col gap-1">
                <p className="text-xs text-subtle">{u.notesLabel}</p>
                {/* Plain text: the notes come from the release page, which nothing signs. */}
                <p className="selectable max-h-48 overflow-y-auto text-sm whitespace-pre-line text-muted-foreground">
                  {available.notes.trim() || u.noNotes}
                </p>
              </div>
              <div className="flex items-start gap-2.5 text-sm">
                <Checkbox checked disabled className="mt-0.5" aria-labelledby={`${id}-backup`} aria-describedby={`${id}-backup-note`} />
                <span className="flex flex-col">
                  <span id={`${id}-backup`} className="font-medium">
                    {u.backupFirst}
                  </span>
                  <span id={`${id}-backup-note`} className="text-muted-foreground">
                    {u.backupFirstNote}
                  </span>
                </span>
              </div>
              <Buttons>
                <span className="flex-1" />
                <Button variant="ghost" disabled={working} onClick={() => setLater(available.version)}>
                  {u.later}
                </Button>
                <Button disabled={working || data.lowDisk} onClick={() => void download()}>
                  <DownloadIcon data-icon="inline-start" aria-hidden />
                  {u.download}
                </Button>
              </Buttons>
            </>
          )}
          {mode === 'downloading' && (
            <div className="flex flex-col gap-2">
              <p className="flex items-center gap-2 text-sm">
                <span className="flex-1">
                  {u.downloading}{' '}
                  <span className="font-mono tabular-nums">{available?.version}</span>
                </span>
                {dl && (
                  <span className="font-mono text-muted-foreground tabular-nums">
                    {fill(u.downloadBytes, { got: props.formatBytes(dl.got), total: props.formatBytes(dl.total) })}
                  </span>
                )}
              </p>
              <div
                role="progressbar"
                aria-label={u.downloadLabel}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className="h-1.5 overflow-hidden rounded-full bg-muted"
              >
                <span className="block h-full rounded-full bg-primary transition-[width] duration-200" style={{ width: `${percent}%` }} />
              </div>
            </div>
          )}
          {mode === 'ready' && data.downloaded && (
            <>
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <Pill tone="ok">{u.ready}</Pill>
                <span className="flex-1 text-muted-foreground">
                  {data.installOnQuit === data.downloaded
                    ? fill(u.onQuitSet, { version: data.downloaded })
                    : fill(u.readyBody, { version: data.downloaded })}
                </span>
              </p>
              <Buttons>
                <span className="flex-1" />
                {data.installOnQuit === data.downloaded ? (
                  <Button variant="ghost" disabled={working} onClick={() => void onQuit(false)}>
                    {u.onQuitCancel}
                  </Button>
                ) : (
                  <Button variant="ghost" disabled={working} onClick={() => void onQuit(true)}>
                    {u.onQuit}
                  </Button>
                )}
                <Button disabled={working || data.lowDisk} onClick={() => void install()}>
                  {busy === 'install' ? <Spinner data-icon="inline-start" aria-hidden /> : <RotateCwIcon data-icon="inline-start" aria-hidden />}
                  {u.installNow}
                </Button>
              </Buttons>
            </>
          )}
          {data.appTooOld && <p className="text-sm text-muted-foreground">{fill(s.server.appTooOld, { version: data.appTooOld })}</p>}
          {data.lowDisk && <p className="text-sm text-warn">{s.server.lowDisk}</p>}
        </div>
      </section>

      <div className="grid items-start gap-4 min-[1081px]:grid-cols-2">
        <section aria-labelledby={`${id}-options`} className={CARD}>
          <div className="px-4 pt-3.5 pb-3">
            <h2 id={`${id}-options`} className="text-h2 font-semibold tracking-tight">
              {u.options}
            </h2>
          </div>
          <PrefSwitch
            label={u.autoCheck}
            body={u.autoCheckBody}
            checked={prefs?.autoCheck}
            disabled={!prefs || props.saving}
            onChange={(on) => void props.onPrefs({ autoCheck: on })}
          />
          <PrefSwitch
            label={u.autoDownload}
            body={u.autoDownloadBody}
            checked={prefs?.autoDownload}
            disabled={!prefs || props.saving}
            onChange={(on) => void props.onPrefs({ autoDownload: on })}
          />
          <PrefSwitch
            label={u.autoInstall}
            body={u.autoInstallBody}
            checked={prefs?.autoInstall}
            disabled={!prefs || props.saving}
            onChange={(on) => void props.onPrefs({ autoInstall: on })}
          />
          <div className="flex flex-wrap items-center gap-3 border-t border-subtle px-4 py-3">
            <div className="min-w-0 flex-1">
              <p id={`${id}-channel`} className="font-medium">
                {u.channel}
              </p>
              <p className="text-sm text-muted-foreground">{u.channelBody}</p>
            </div>
            <ToggleGroup
              aria-labelledby={`${id}-channel`}
              size="sm"
              variant="outline"
              spacing={0}
              disabled={!prefs || props.saving || working}
              value={prefs ? [prefs.channel] : []}
              onValueChange={(value: unknown[]) => {
                const next = value[0];
                if (typeof next === 'string' && (CHANNELS as readonly string[]).includes(next)) void channel(next as Channel);
              }}
            >
              {CHANNELS.map((c) => (
                <ToggleGroupItem key={c} value={c}>
                  {u.channels[c]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        </section>

        <section aria-labelledby={`${id}-history`} className={CARD}>
          <div className="px-4 pt-3.5 pb-3">
            <h2 id={`${id}-history`} className="text-h2 font-semibold tracking-tight">
              {u.history}
            </h2>
          </div>
          {data.history.length === 0 ? (
            <p className="px-4 pb-3.5 text-sm text-muted-foreground">{u.historyEmpty}</p>
          ) : (
            <table className="w-full text-sm">
              <tbody>
                {data.history.map((entry, i) => (
                  <tr key={`${entry.at}-${entry.version}`} className="border-t border-subtle">
                    <td className="py-2.5 pl-4">
                      <span className="flex items-center gap-2">
                        <span className="font-mono tabular-nums">{entry.version}</span>
                        {i === 0 && entry.version === data.version && <Pill tone="ok">{u.inUse}</Pill>}
                      </span>
                    </td>
                    <td className="py-2.5 text-muted-foreground tabular-nums">{formatDay(entry.at, lang)}</td>
                    <td className="py-2.5 pr-4 text-right text-xs text-muted-foreground">{changeText(u, entry)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </>
  );
}
