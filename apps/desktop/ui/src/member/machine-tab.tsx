import { CheckIcon, FolderOpenIcon, Trash2Icon, TriangleAlertIcon } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { Confirm, PrefSwitch } from '../control/status-tab';
import { asUiError, type Bridge, type MemberState, type UiError, type UninstallResult } from '../lib/bridge';
import { useStrings } from '../lib/i18n';
import { isMac } from '../lib/platform';
import { Buttons, DetailsDisclosure, ErrorPanel, Frame, Working } from '../steps';
import { CARD } from './shared';

/** This computer: starting with it, the versions, the logs folder, and taking Gomfeed off it. */
export function MachineTab(props: { bridge: Bridge; state: MemberState; onChanged: () => void; onRemoved: (result: UninstallResult) => void }) {
  const { bridge, state } = props;
  const s = useStrings();
  const m = s.member.machine;
  const id = useId();
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  const [deleteData, setDeleteData] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [error, setError] = useState<UiError | null>(null);
  const [lastDelete, setLastDelete] = useState(false);

  useEffect(() => {
    const sub = bridge.onUninstallLog((line) => setLines((all) => [...all, line]));
    return () => void sub.then((off) => off());
  }, [bridge]);

  const autostart = async (on: boolean) => {
    setSaving(true);
    setError(null);
    try {
      await bridge.setAutostart(on);
    } catch (err) {
      setError(asUiError(err));
    } finally {
      setSaving(false);
      props.onChanged();
    }
  };

  const uninstall = async (withData: boolean) => {
    setRemoving(true);
    setLastDelete(withData);
    setLines([]);
    setError(null);
    try {
      props.onRemoved(await bridge.uninstall(withData));
    } catch (err) {
      setError(asUiError(err));
      props.onChanged();
    } finally {
      setRemoving(false);
    }
  };

  const busy = saving || removing;

  return (
    <>
      {/* The page's title names this card: its first row draws no line above it. */}
      <section aria-label={s.member.nav.machine} className={cn(CARD, 'overflow-hidden [&>:first-child]:border-t-0')}>
        <PrefSwitch
          label={m.autostart}
          body={state.autostart === null ? m.autostartUnset : m.autostartBody}
          checked={state.autostart ?? false}
          disabled={busy || state.autostart === null}
          onChange={(on) => void autostart(on)}
        />
        <dl className="grid grid-cols-[minmax(0,12rem)_minmax(0,1fr)] gap-x-6 gap-y-2 border-t border-subtle px-4 py-3 text-sm">
          <dt className="col-span-2 font-medium">{m.versions}</dt>
          <dt className="text-muted-foreground">{m.appVersion}</dt>
          <dd className="tabular-nums">{state.appVersion || m.none}</dd>
          <dt className="text-muted-foreground">{m.engineVersion}</dt>
          <dd className="tabular-nums">{state.engineVersion ?? m.none}</dd>
        </dl>
        <div className="flex items-center gap-4 border-t border-subtle px-4 py-3">
          <p className="min-w-0 flex-1 truncate font-mono text-xs leading-5 text-muted-foreground" title={state.logsDir ?? undefined}>
            {state.logsDir}
          </p>
          <Button variant="outline" onClick={() => void bridge.openLogsFolder().catch((err: unknown) => setError(asUiError(err)))}>
            <FolderOpenIcon data-icon="inline-start" aria-hidden />
            {s.server.logs}
          </Button>
        </div>
        {error && !removing && (
          <div className="border-t border-subtle px-4 py-3">
            <ErrorPanel
              error={error}
              disabled={busy}
              onAction={(action) => {
                if (action === 'retry' && error.key === 'uninstallFailed') void uninstall(lastDelete);
                else setError(null);
              }}
            />
          </div>
        )}
      </section>

      <section aria-labelledby={`${id}-danger`} className={cn(CARD, 'flex flex-col gap-3 px-4 py-3.5 ring-destructive/40')}>
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <h2 id={`${id}-danger`} className="text-h2 font-semibold tracking-tight">
              {m.danger}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">{m.dangerBody}</p>
          </div>
          <Button variant="destructive" disabled={busy} onClick={() => setAsking(true)}>
            <Trash2Icon data-icon="inline-start" aria-hidden />
            {m.uninstall}
          </Button>
        </div>
        {removing && <Working text={m.uninstalling} />}
        {lines.length > 0 && (
          <DetailsDisclosure detail={lines.join('\n')} copyLabel={null} />
        )}
      </section>

      <Confirm
        open={asking}
        onOpenChange={(open) => {
          setAsking(open);
          if (!open) setDeleteData(false);
        }}
        title={m.uninstallTitle}
        body={m.uninstallBody}
        action={m.uninstallAction}
        destructive
        onConfirm={() => void uninstall(deleteData)}
      >
        <div className="flex items-start gap-2.5 text-sm">
          <Checkbox
            className="mt-0.5"
            checked={deleteData}
            aria-labelledby={`${id}-delete`}
            aria-describedby={`${id}-delete-help`}
            onCheckedChange={(on) => setDeleteData(on === true)}
          />
          <span className="flex flex-col">
            <span id={`${id}-delete`} className="font-medium">
              {m.deleteData}
            </span>
            <span id={`${id}-delete-help`} className="text-muted-foreground">
              {m.deleteDataHelp}
            </span>
          </span>
        </div>
      </Confirm>
    </>
  );
}

/** After the uninstall: what it did, and the app the member removes themselves. */
export function RemovedPage(props: { bridge: Bridge; result: UninstallResult; version: string }) {
  const s = useStrings();
  const m = s.member.machine;
  const { result } = props;
  const [error, setError] = useState<UiError | null>(null);
  const mac = isMac();
  return (
    <Frame headline={m.doneTitle} subline={mac ? m.doneMac : m.doneWindows} loading={false} version={props.version || null}>
      <div className="flex flex-col gap-3">
        <ul className="flex flex-col gap-2">
          <Line ok={result.revoked !== false} text={result.revoked === false ? m.notRevoked : m.revoked} />
          {result.dataLeft.length > 0 ? <Line ok={false} text={m.dataLeft} /> : <Line ok text={result.dataDeleted ? m.dataDeleted : m.dataKept} />}
        </ul>
        {result.revoked === false && result.revokeError && <DetailsDisclosure code={result.revokeError.code} detail={result.revokeError.detail} />}
        {result.dataLeft.length > 0 && <DetailsDisclosure detail={result.dataLeft.join('\n')} />}
        <Buttons>
          <Button onClick={() => void props.bridge.showAppRemoval().catch((err: unknown) => setError(asUiError(err)))}>
            <FolderOpenIcon data-icon="inline-start" aria-hidden />
            {mac ? m.showMac : m.showWindows}
          </Button>
        </Buttons>
        {error && <ErrorPanel error={error} disabled={false} onAction={() => setError(null)} />}
      </div>
    </Frame>
  );
}

function Line({ ok, text }: { ok: boolean; text: string }) {
  const Icon = ok ? CheckIcon : TriangleAlertIcon;
  return (
    <li className={cn('flex items-start gap-2', ok ? 'text-ok' : 'text-warn')}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span className="text-foreground">{text}</span>
    </li>
  );
}
