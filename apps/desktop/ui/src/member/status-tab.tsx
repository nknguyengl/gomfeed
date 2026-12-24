import { CheckIcon, ExternalLinkIcon, ListChecksIcon, PauseIcon, PlayIcon, RotateCwIcon } from 'lucide-react';
import { useCallback, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { LogsCard } from '../control/logs-card';
import { NoticeBar, StateCard } from '../control/shell';
import { PrefSwitch, UsageSwitch } from '../control/status-tab';
import { type Action, asUiError, type Bridge, type FinishResult, type Lang, type LogLevel, type MemberState, type TrayState, type UiError } from '../lib/bridge';
import { useStrings } from '../lib/i18n';
import { CheckList, type CheckFix, ErrorPanel, Working } from '../steps';
import { CARD } from './shared';

/** The states where the background agent runs or could: the others need the setup steps first. */
const PAUSABLE: TrayState[] = ['running', 'paused', 'needNetworkLogin'];

type Busy = null | 'pause' | 'finish';

/**
 * This computer's social reading, framed as the server's Status tab: what it does and for whom, with
 * pause or resume and a check of the whole setup; what to fix first; then its logs, starting at login
 * and the install statistics switch.
 */
export function StatusTab(props: {
  bridge: Bridge;
  state: MemberState;
  lang: Lang;
  pollMs: number;
  onSetup: () => void;
  onProfiles: () => void;
  onChanged: () => void;
}) {
  const { bridge, state } = props;
  const s = useStrings();
  const m = s.member.status;
  const id = useId();
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [checked, setChecked] = useState<FinishResult | null>(null);
  const [last, setLast] = useState<'pause' | 'finish'>('finish');
  const [saving, setSaving] = useState(false);
  const [autostartError, setAutostartError] = useState<UiError | null>(null);
  const [wanted, setWanted] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const readLogs = useCallback((level: LogLevel, limit: number) => bridge.agentLogs(level, limit), [bridge]);

  const run = async (kind: Exclude<Busy, null>, work: () => Promise<void>) => {
    setBusy(kind);
    setLast(kind);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(asUiError(err));
    } finally {
      setBusy(null);
      props.onChanged();
    }
  };

  const togglePause = () => run('pause', () => bridge.setPaused(state.running));
  const check = () =>
    run('finish', async () => {
      setChecked(null);
      setChecked(await bridge.finish());
    });

  const act = (action: Action) => {
    switch (action) {
      case 'retry':
        return void (last === 'pause' ? togglePause() : check());
      case 'loginAgain':
      case 'reinstall':
        return props.onSetup();
      case 'installChrome':
        return void bridge.openLink('chromeDownload');
      case 'copyDetails':
        return;
    }
  };
  const fix = (what: CheckFix) =>
    what === 'openProfile' ? void bridge.openProfile().catch((err: unknown) => setError(asUiError(err))) : act(what);

  const autostart = async (on: boolean) => {
    setWanted(on);
    setSaving(true);
    setAutostartError(null);
    try {
      await bridge.setAutostart(on);
    } catch (err) {
      setAutostartError(asUiError(err));
    } finally {
      setSaving(false);
      props.onChanged();
    }
  };

  const tray = state.tray;
  const account = state.account;
  const failed = checked?.checks.filter((c) => c.status === 'fail') ?? [];
  const warned = checked?.checks.filter((c) => c.status === 'warn') ?? [];
  const shownError = error ?? state.error;
  // The app runs one long step at a time: while one runs, the others wait.
  const locked = busy !== null || saving;

  return (
    <>
      <StateCard
        id={`${id}-state`}
        headline={m.headlines[tray]}
        busy={busy !== null}
        subline={m.lines[tray]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {PAUSABLE.includes(tray) ? (
              <Button variant={state.running ? 'outline' : 'default'} disabled={locked} onClick={() => void togglePause()}>
                {state.running ? <PauseIcon data-icon="inline-start" aria-hidden /> : <PlayIcon data-icon="inline-start" aria-hidden />}
                {state.running ? s.tray.pause : s.tray.resume}
              </Button>
            ) : (
              tray !== 'unknown' && (
                <Button disabled={locked} onClick={props.onSetup}>
                  <ListChecksIcon data-icon="inline-start" aria-hidden />
                  {s.member.openSetup}
                </Button>
              )
            )}
            <Button variant="outline" disabled={locked} onClick={() => void check()}>
              {busy === 'finish' ? <Spinner data-icon="inline-start" aria-hidden /> : <RotateCwIcon data-icon="inline-start" aria-hidden />}
              {m.check}
            </Button>
          </div>
        }
        foot={
          <>
            {busy === 'finish' && <Working text={s.finish.checking} />}
            {checked && busy !== 'finish' && (
              <div className="flex flex-col gap-3 border-t border-subtle pt-3">
                {checked.started ? (
                  <p className="flex items-start gap-2 text-ok">
                    <CheckIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                    {s.finish.ok}
                  </p>
                ) : (
                  <>
                    <p>{s.finish.failed}</p>
                    <CheckList checks={failed} disabled={locked} onFix={fix} />
                  </>
                )}
                {warned.length > 0 && (
                  <>
                    <p className="text-sm text-muted-foreground">{s.finish.warn}</p>
                    <CheckList checks={warned} disabled={locked} onFix={fix} />
                  </>
                )}
              </div>
            )}
            {shownError && <ErrorPanel error={shownError} disabled={locked} onAction={act} />}
          </>
        }
      >
        {account && (
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span className="text-muted-foreground">{m.readsFor}</span>
            {account.workspaceName && <span className="font-medium">{account.workspaceName}</span>}
            {account.workspaceName && account.hubUrl && (
              <span className="text-subtle" aria-hidden>
                ·
              </span>
            )}
            {account.hubUrl && <span className="selectable min-w-0 truncate font-mono text-xs text-muted-foreground">{account.hubUrl}</span>}
            <Button variant="ghost" size="sm" onClick={() => void bridge.openLink('hub')}>
              <ExternalLinkIcon data-icon="inline-start" aria-hidden />
              {s.tray.openHub}
            </Button>
          </div>
        )}
      </StateCard>

      {tray === 'needNetworkLogin' && <NoticeBar title={m.notice} body={m.noticeBody} action={m.noticeAction} onAction={props.onProfiles} />}

      <div className="grid items-start gap-4 min-[1081px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <LogsCard
          read={readLogs}
          lang={props.lang}
          pollMs={props.pollMs}
          body={m.logsBody}
          open={logsOpen}
          onOpenChange={setLogsOpen}
          diagnostics={{ save: bridge.saveAgentDiagnostics, reveal: bridge.revealDiagnostics }}
        />

        <section aria-labelledby={`${id}-machine`} className={CARD}>
          <div className="px-4 pt-3.5 pb-3">
            <h2 id={`${id}-machine`} className="text-h2 font-semibold tracking-tight">
              {m.machine}
            </h2>
            {state.logsDir && (
              <p className="selectable mt-0.5 truncate font-mono text-xs text-muted-foreground" title={state.logsDir}>
                {state.logsDir}
              </p>
            )}
          </div>
          <PrefSwitch
            label={m.autostart}
            body={state.autostart === null ? m.autostartUnset : state.server ? s.member.server.autostartBody : m.autostartBody}
            checked={state.autostart ?? false}
            disabled={locked || state.autostart === null}
            onChange={(on) => void autostart(on)}
          />
          {autostartError && (
            <div className="border-t border-subtle px-4 py-3">
              <ErrorPanel error={autostartError} disabled={locked} onAction={(action) => (action === 'retry' ? void autostart(wanted) : setAutostartError(null))} />
            </div>
          )}
          {/* The server's computer has the switch in the Gomfeed window, with the app's other choices. */}
          {!state.server && <UsageSwitch bridge={bridge} />}
        </section>
      </div>
    </>
  );
}
