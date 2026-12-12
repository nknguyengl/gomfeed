import { ArrowLeftRightIcon, CheckIcon, LogOutIcon, TriangleAlertIcon } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { Confirm } from '../control/status-tab';
import { asUiError, type Bridge, type MemberState, type SwitchResult, type UiError } from '../lib/bridge';
import { errorText, fill, type Strings, useStrings } from '../lib/i18n';
import { Buttons, DetailsDisclosure, ErrorPanel, Working } from '../steps';
import { CARD } from './shared';

/**
 * A failed revoke the member may sign out without: Gomfeed did not answer, is too old to revoke, or the
 * login on this computer cannot be read, so there is no key to revoke with.
 */
export function canSignOutAnyway(error: UiError): boolean {
  return error.code === 'UPSTREAM_BROKEN' || error.code === 'TIMEOUT' || error.key === 'hubTooOld' || error.key === 'needSetup';
}

/** What a switch did, for the line under the buttons. `left` is the workspace before it, by name. */
interface Switched {
  result: SwitchResult;
  left: string | null;
  leftId: string | null;
}

type Busy = null | 'switch' | 'signOut';

/** The workspace this computer reads posts for: who approved it, moving it to another, signing it out. */
export function AccountTab(props: { bridge: Bridge; state: MemberState; onChanged: () => void; onSignedOut: () => void; onSetup: () => void }) {
  const { bridge, state } = props;
  const s = useStrings();
  const a = s.member.account;
  const id = useId();
  const [busy, setBusy] = useState<Busy>(null);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<UiError | null>(null);
  const [switched, setSwitched] = useState<Switched | null>(null);
  const [asking, setAsking] = useState<null | 'switch' | 'signOut'>(null);
  // The revoke that failed, for the second question: sign out without it?
  const [unrevoked, setUnrevoked] = useState<UiError | null>(null);
  const [last, setLast] = useState<'switch' | 'signOut'>('switch');

  useEffect(() => {
    const sub = bridge.onLoginUrl(() => setWaiting(true));
    return () => void sub.then((off) => off());
  }, [bridge]);

  const account = state.account;

  const switchWorkspace = async () => {
    const left = account?.workspaceName ?? null;
    const leftId = account?.workspaceId ?? null;
    setLast('switch');
    setBusy('switch');
    setWaiting(false);
    setError(null);
    setSwitched(null);
    try {
      setSwitched({ result: await bridge.switchWorkspace(), left, leftId });
    } catch (err) {
      const e = asUiError(err);
      // A cancel the member asked for leaves the workspace as it was, and says nothing.
      if (e.key !== 'cancelled') setError(e);
    } finally {
      setBusy(null);
      setWaiting(false);
      props.onChanged();
    }
  };

  const signOut = async (revoke: boolean) => {
    setLast('signOut');
    setBusy('signOut');
    setError(null);
    try {
      await bridge.signOut(revoke);
      props.onSignedOut();
      return;
    } catch (err) {
      const e = asUiError(err);
      if (revoke && canSignOutAnyway(e)) setUnrevoked(e);
      else setError(e);
    } finally {
      setBusy(null);
    }
    props.onChanged();
  };

  return (
    <>
      <section aria-labelledby={`${id}-workspace`} className={cn(CARD, 'overflow-hidden')}>
        <div className="px-4 pt-3.5 pb-3">
          <p className="text-sm text-muted-foreground">{a.workspace}</p>
          <h2 id={`${id}-workspace`} className="text-h2 font-semibold tracking-tight">
            {account ? (account.workspaceName ?? a.noName) : a.notLoggedIn}
          </h2>
          {account && !account.workspaceName && <DetailsDisclosure className="mt-1" detail={`workspace ${account.workspaceId}`} />}
        </div>
        {account && (
          <dl className="grid grid-cols-[minmax(0,12rem)_minmax(0,1fr)] gap-x-6 gap-y-2.5 border-t border-subtle px-4 py-3 text-sm">
            <dt className="text-muted-foreground">{a.address}</dt>
            <dd className="selectable min-w-0 truncate font-mono text-xs leading-5" title={account.hubUrl ?? undefined}>
              {account.hubUrl ?? a.unknown}
            </dd>
            <dt className="text-muted-foreground">{a.owner}</dt>
            <dd className="min-w-0 truncate">{account.ownerName ?? a.unknown}</dd>
          </dl>
        )}
        <div className="flex items-center gap-4 border-t border-subtle px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="font-medium">{a.switch}</p>
            <p className="text-sm text-muted-foreground">{state.server ? s.member.server.switchHelp : a.switchHelp}</p>
          </div>
          <Button variant="outline" disabled={busy !== null || !account} onClick={() => setAsking('switch')}>
            {busy === 'switch' ? <Spinner data-icon="inline-start" aria-hidden /> : <ArrowLeftRightIcon data-icon="inline-start" aria-hidden />}
            {a.switchAction}
          </Button>
        </div>
        {busy === 'switch' && (
          <div className="flex flex-col gap-3 border-t border-subtle px-4 py-3">
            <Working text={waiting ? a.switchWaiting : s.app.working} />
            <Buttons>
              <Button variant="outline" disabled={!waiting} onClick={() => void bridge.reopenLoginPage()}>
                {s.login.reopen}
              </Button>
              <Button variant="ghost" onClick={() => void bridge.cancel()}>
                {s.app.cancel}
              </Button>
            </Buttons>
          </div>
        )}
        {switched && busy === null && (
          // Until the state is read again, the name shown is still the one left.
          <SwitchOutcome s={s} switched={switched} now={account && account.workspaceId === switched.result.workspaceId ? account.workspaceName : null} />
        )}
        <div className="flex items-center gap-4 border-t border-subtle px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="font-medium">{a.signOut}</p>
            <p className="text-sm text-muted-foreground">{a.signOutHelp}</p>
          </div>
          <Button variant="outline" disabled={busy !== null || !account} onClick={() => setAsking('signOut')}>
            {busy === 'signOut' ? <Spinner data-icon="inline-start" aria-hidden /> : <LogOutIcon data-icon="inline-start" aria-hidden />}
            {a.signOutAction}
          </Button>
        </div>
        {error && (
          <div className="border-t border-subtle px-4 py-3">
            <ErrorPanel
              error={error}
              disabled={busy !== null}
              onAction={(action) => {
                setError(null);
                // Any other fix (log in again, reinstall) is done in the setup steps.
                if (action !== 'retry') props.onSetup();
                else void (last === 'switch' ? switchWorkspace() : signOut(true));
              }}
            />
          </div>
        )}
      </section>

      <Confirm
        open={asking === 'switch'}
        onOpenChange={(open) => !open && setAsking(null)}
        title={a.switchTitle}
        body={a.switchBody}
        action={a.switchAction}
        onConfirm={() => void switchWorkspace()}
      >
        <ul className="flex list-disc flex-col gap-1.5 pl-5 text-sm">
          {a.switchPoints.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
      </Confirm>
      <Confirm
        open={asking === 'signOut'}
        onOpenChange={(open) => !open && setAsking(null)}
        title={a.signOutTitle}
        body={a.signOutBody}
        action={a.signOutAction}
        destructive
        onConfirm={() => void signOut(true)}
      />
      <Confirm
        open={unrevoked !== null}
        onOpenChange={(open) => !open && setUnrevoked(null)}
        title={a.forceTitle}
        body={unrevoked ? `${errorText(s, unrevoked.key)} ${a.forceBody}` : ''}
        action={a.forceAction}
        destructive
        onConfirm={() => {
          setUnrevoked(null);
          void signOut(false);
        }}
      />
    </>
  );
}

/** Where the computer went, and whether the computer left behind was revoked. */
function SwitchOutcome({ s, switched, now }: { s: Strings; switched: Switched; now: string | null }) {
  const a = s.member.account;
  const { previous, restartFailed, workspaceId } = switched.result;
  const kept = previous?.outcome === 'kept';
  // Approving the workspace left again still revoked the computer there, with its accounts.
  const again = workspaceId === switched.leftId && previous?.outcome === 'revoked';
  return (
    <div role="status" className="flex flex-col gap-2 border-t border-subtle px-4 py-3">
      <p className="flex items-start gap-2 text-ok">
        <CheckIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
        {now ? fill(a.switched, { name: now }) : a.switchedNew}
      </p>
      {again && (
        <p className="flex items-start gap-2 text-warn">
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          {a.sameWorkspace}
        </p>
      )}
      {kept && (
        <div className="flex flex-col gap-1">
          <p className="flex items-start gap-2 text-warn">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
            {switched.left ? fill(a.kept, { name: switched.left }) : a.keptUnnamed}
          </p>
          {previous?.reason && <DetailsDisclosure className="pl-6" detail={previous.reason} />}
        </div>
      )}
      {restartFailed && (
        <p className="flex items-start gap-2 text-warn">
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          {a.restartFailed}
        </p>
      )}
    </div>
  );
}
