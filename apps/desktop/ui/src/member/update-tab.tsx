import { CheckIcon, FolderOpenIcon, Trash2Icon, TriangleAlertIcon } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { type AppUpdate, AppUpdateCard } from '../app-update';
import { Confirm } from '../control/status-tab';
import { asUiError, type Bridge, type Lang, type UiError, type UninstallResult } from '../lib/bridge';
import { useStrings } from '../lib/i18n';
import { isMac } from '../lib/platform';
import { formatBytes } from '../server';
import { Buttons, DetailsDisclosure, ErrorPanel, Frame, Working } from '../steps';
import { CARD } from './shared';

/**
 * A member's computer kept up to date: the app's update, then taking Gomfeed off this computer at the
 * bottom, as the server's Backup tab ends with deleting its data. Never on the server's computer, whose
 * app updates from the server's window and which Gomfeed itself needs.
 */
export function UpdateTab(props: { bridge: Bridge; lang: Lang; update: AppUpdate; onChanged: () => void; onRemoved: (result: UninstallResult) => void }) {
  const { bridge } = props;
  const s = useStrings();
  const u = s.member.update;
  const id = useId();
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

  return (
    <>
      <AppUpdateCard update={props.update} lang={props.lang} serverBusy={false} formatBytes={(b) => formatBytes(b, props.lang)} note={u.appNote} />

      <section aria-labelledby={`${id}-remove`} className={cn(CARD, 'flex flex-col gap-3 px-4 py-3.5 ring-err/40')}>
        <p className="text-xs font-medium tracking-wide text-err uppercase">{u.danger}</p>
        <div className="flex items-center gap-4">
          <div className="min-w-0 flex-1">
            <h2 id={`${id}-remove`} className="text-h2 font-semibold tracking-tight">
              {u.title}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">{u.dangerBody}</p>
          </div>
          <Button variant="destructive" disabled={removing} onClick={() => setAsking(true)}>
            <Trash2Icon data-icon="inline-start" aria-hidden />
            {u.uninstall}
          </Button>
        </div>
        {removing && <Working text={u.uninstalling} />}
        {lines.length > 0 && <DetailsDisclosure detail={lines.join('\n')} copyLabel={null} />}
        {error && !removing && (
          <ErrorPanel
            error={error}
            disabled={removing}
            onAction={(action) => {
              if (action === 'retry' && error.key === 'uninstallFailed') void uninstall(lastDelete);
              else setError(null);
            }}
          />
        )}
      </section>

      <Confirm
        open={asking}
        onOpenChange={(open) => {
          setAsking(open);
          if (!open) setDeleteData(false);
        }}
        title={u.uninstallTitle}
        body={u.uninstallBody}
        action={u.uninstallAction}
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
              {u.deleteData}
            </span>
            <span id={`${id}-delete-help`} className="text-muted-foreground">
              {u.deleteDataHelp}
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
  const u = s.member.update;
  const { result } = props;
  const [error, setError] = useState<UiError | null>(null);
  const mac = isMac();
  return (
    <Frame headline={u.doneTitle} subline={mac ? u.doneMac : u.doneWindows} loading={false} version={props.version || null}>
      <div className="flex flex-col gap-3">
        <ul className="flex flex-col gap-2">
          <Line ok={result.revoked !== false} text={result.revoked === false ? u.notRevoked : u.revoked} />
          {result.dataLeft.length > 0 ? <Line ok={false} text={u.dataLeft} /> : <Line ok text={result.dataDeleted ? u.dataDeleted : u.dataKept} />}
        </ul>
        {result.revoked === false && result.revokeError && <DetailsDisclosure code={result.revokeError.code} detail={result.revokeError.detail} />}
        {result.dataLeft.length > 0 && <DetailsDisclosure detail={result.dataLeft.join('\n')} />}
        <Buttons>
          <Button onClick={() => void props.bridge.showAppRemoval().catch((err: unknown) => setError(asUiError(err)))}>
            <FolderOpenIcon data-icon="inline-start" aria-hidden />
            {mac ? u.showMac : u.showWindows}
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
