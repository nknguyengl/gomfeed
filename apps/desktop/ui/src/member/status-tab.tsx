import { CheckIcon, ExternalLinkIcon, ListChecksIcon, PauseIcon, PlayIcon, RotateCwIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { type AppUpdate, AppUpdateLine } from '../app-update';
import { type Action, asUiError, type Bridge, type FinishResult, type MemberState, type TrayState, type UiError } from '../lib/bridge';
import { useStrings } from '../lib/i18n';
import { Buttons, CheckList, type CheckFix, ErrorPanel, Pill, Working } from '../steps';
import { CARD, TRAY_TONES } from './shared';

/** The states where the background agent runs or could: the others need the setup steps first. */
const PAUSABLE: TrayState[] = ['running', 'paused', 'needNetworkLogin'];

type Busy = null | 'pause' | 'finish';

/** What the tray says of this computer, with pause or resume, a check of the whole setup, and the app's update. */
export function StatusTab(props: { bridge: Bridge; state: MemberState; update: AppUpdate; onSetup: () => void; onChanged: () => void }) {
  const { bridge, state } = props;
  const s = useStrings();
  const m = s.member.status;
  const id = useId();
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [checked, setChecked] = useState<FinishResult | null>(null);
  const [last, setLast] = useState<'pause' | 'finish'>('finish');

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

  const tray = state.tray;
  const failed = checked?.checks.filter((c) => c.status === 'fail') ?? [];
  const warned = checked?.checks.filter((c) => c.status === 'warn') ?? [];

  return (
    <>
      <section aria-labelledby={`${id}-state`} className={cn(CARD, 'flex flex-col gap-3 px-4 py-3.5')}>
        <div className="flex items-start gap-2.5">
          <Pill tone={TRAY_TONES[tray]}>{s.tray[tray]}</Pill>
          <p id={`${id}-state`}>{m.lines[tray]}</p>
        </div>
        <Buttons>
          {PAUSABLE.includes(tray) ? (
            <Button variant={state.running ? 'outline' : 'default'} disabled={busy !== null} onClick={() => void togglePause()}>
              {busy === 'pause' ? <Spinner data-icon="inline-start" aria-hidden /> : state.running ? <PauseIcon data-icon="inline-start" aria-hidden /> : <PlayIcon data-icon="inline-start" aria-hidden />}
              {state.running ? s.tray.pause : s.tray.resume}
            </Button>
          ) : (
            tray !== 'unknown' && (
              <Button disabled={busy !== null} onClick={props.onSetup}>
                <ListChecksIcon data-icon="inline-start" aria-hidden />
                {s.member.openSetup}
              </Button>
            )
          )}
          <Button variant="outline" disabled={busy !== null} onClick={() => void check()}>
            {busy === 'finish' ? <Spinner data-icon="inline-start" aria-hidden /> : <RotateCwIcon data-icon="inline-start" aria-hidden />}
            {m.check}
          </Button>
          <Button variant="outline" onClick={() => void bridge.openLink('hub')}>
            <ExternalLinkIcon data-icon="inline-start" aria-hidden />
            {s.tray.openHub}
          </Button>
        </Buttons>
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
                <CheckList checks={failed} disabled={busy !== null} onFix={fix} />
              </>
            )}
            {warned.length > 0 && (
              <>
                <p className="text-sm text-muted-foreground">{s.finish.warn}</p>
                <CheckList checks={warned} disabled={busy !== null} onFix={fix} />
              </>
            )}
          </div>
        )}
        {error && <ErrorPanel error={error} disabled={busy !== null} onAction={act} />}
        {!error && state.error && <ErrorPanel error={state.error} disabled={busy !== null} onAction={act} />}
      </section>
      <div className="flex min-h-6 items-center text-sm text-muted-foreground">
        <AppUpdateLine update={props.update} />
      </div>
    </>
  );
}
