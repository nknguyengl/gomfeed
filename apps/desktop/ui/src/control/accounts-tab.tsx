import { ExternalLinkIcon } from 'lucide-react';
import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Spinner } from '@/components/ui/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { type Account, type Accounts, asUiError, type Bridge, type UiError } from '../lib/bridge';
import { fill, useStrings } from '../lib/i18n';
import { Buttons, ErrorPanel } from '../steps';
import { Savebar } from './savebar';
import { TabActions, TabFoot } from './shell';

const CARD = 'overflow-hidden rounded-xl bg-card ring-1 ring-border ring-inset';

type Busy = null | 'admins' | 'reset';

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * The accounts signed up on this server, one row each: who is an administrator of the system pages, and
 * a new password for someone locked out, set on a one-time page the browser opens here. Mail is not
 * needed for either. A change of the administrators waits in the save bar; saving restarts the hub.
 * Shown while the server runs: the hub's own commands read the accounts. Each reading runs one and is
 * audited, so `reload` changes when the server starts or settings are saved, not with every upkeep.
 */
export function AccountsTab(props: { bridge: Bridge; reload: string; onSaved: () => void }) {
  const { bridge } = props;
  const strings = useStrings();
  const s = strings.server.accounts;
  const id = useId();
  const [data, setData] = useState<Accounts | null>(null);
  const [admins, setAdmins] = useState<string[]>([]);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [resetting, setResetting] = useState<Account | null>(null);
  const [opened, setOpened] = useState<Account | null>(null);
  const [refused, setRefused] = useState(false);

  // The administrators as last read: a reading replaces the ticks only while they still match it.
  const shown = useRef<string[]>([]);

  const load = useCallback(async () => {
    try {
      const next = await bridge.serverAccounts();
      const saved = next.accounts.filter((a) => a.admin).map((a) => a.id);
      const before = shown.current;
      shown.current = saved;
      setData(next);
      setAdmins((ticked) => (sameSet(ticked, before) ? saved : ticked));
    } catch (err) {
      setError(asUiError(err));
    }
  }, [bridge]);

  useEffect(() => {
    void load();
  }, [load, props.reload]);

  const savedAdmins = data?.accounts.filter((a) => a.admin).map((a) => a.id) ?? [];
  // Each account ticked or unticked since the last reading is one change.
  const count = admins.filter((a) => !savedAdmins.includes(a)).length + savedAdmins.filter((a) => !admins.includes(a)).length;
  const full = data !== null && admins.length >= data.adminsMax;

  const saveAdmins = async () => {
    setBusy('admins');
    setError(null);
    setOpened(null);
    setRefused(false);
    try {
      const out = await bridge.saveIntegrations({ admins });
      setRefused(out.issues.length > 0);
      if (out.issues.length === 0) {
        toast.success(strings.server.integrations.saved);
        props.onSaved();
      }
    } catch (err) {
      setError(asUiError(err));
    }
    setBusy(null);
    await load();
  };

  const reset = async (account: Account) => {
    setBusy('reset');
    setError(null);
    setResetting(null);
    try {
      await bridge.openResetLink(account.id);
      setOpened(account);
    } catch (err) {
      setError(asUiError(err));
    }
    setBusy(null);
  };

  const tick = (account: string, on: boolean) => {
    setRefused(false);
    setAdmins((list) => (on ? [...list, account] : list.filter((x) => x !== account)));
  };

  return (
    <>
      <TabActions>
        <Button variant="outline" onClick={() => void bridge.openLink({ guide: 'accounts' })}>
          {s.guide}
          <ExternalLinkIcon data-icon="inline-end" aria-hidden />
        </Button>
      </TabActions>
      {error && (
        <ErrorPanel
          error={error}
          disabled={busy !== null}
          onAction={(a) => (a === 'openLogs' ? void bridge.openLink('logs') : void load().then(() => setError(null)))}
        />
      )}
      <div aria-live="polite" className="flex flex-col gap-1 text-sm empty:hidden">
        {busy === 'reset' && <Spinner aria-hidden />}
        {opened && <p>{fill(s.resetOpened, { email: opened.email })}</p>}
        {refused && <p className="text-err">{s.adminsRefused}</p>}
      </div>
      <div className={CARD}>
        {!data && !error && (
          <div className="flex items-center gap-2 px-4 py-3.5 text-muted-foreground">
            <Spinner aria-hidden />
          </div>
        )}
        {data && data.accounts.length === 0 && <p className="px-4 py-3.5 text-sm text-muted-foreground">{s.none}</p>}
        {data && data.accounts.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow className="border-subtle">
                <TableHead className="pl-4 text-muted-foreground">{s.columns.account}</TableHead>
                <TableHead className="text-muted-foreground">{s.columns.workspaces}</TableHead>
                <TableHead className="text-muted-foreground">{s.columns.admin}</TableHead>
                <TableHead className="pr-4 text-right text-muted-foreground">
                  <span className="sr-only">{s.columns.actions}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.accounts.map((a) => {
                const admin = admins.includes(a.id);
                return (
                  <Fragment key={a.id}>
                    <TableRow className="border-subtle">
                      <TableCell className="max-w-0 pl-4">
                        <p className="selectable truncate">{a.email}</p>
                        <p className="truncate text-sm text-muted-foreground">{a.name}</p>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground tabular-nums">{fill(s.workspaces, { count: a.workspaces })}</TableCell>
                      <TableCell>
                        <Checkbox
                          aria-label={s.admin}
                          checked={admin}
                          disabled={busy !== null || (!admin && full)}
                          onCheckedChange={(on) => tick(a.id, on)}
                        />
                      </TableCell>
                      <TableCell className="pr-4 text-right">
                        <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => setResetting(a)}>
                          {s.reset}
                        </Button>
                      </TableCell>
                    </TableRow>
                    {resetting?.id === a.id && (
                      <TableRow className="border-subtle hover:bg-transparent">
                        <TableCell colSpan={4} className="px-4 whitespace-normal">
                          <div role="alertdialog" aria-labelledby={`${id}-reset`} className="flex flex-col gap-2 rounded-lg bg-warn-bg p-3">
                            <p id={`${id}-reset`} className="font-medium">
                              {fill(s.resetTitle, { email: a.email })}
                            </p>
                            <p className="text-sm">{s.resetBody}</p>
                            <Buttons>
                              <Button disabled={busy !== null} onClick={() => void reset(a)}>
                                {s.resetOpen}
                              </Button>
                              <Button variant="ghost" onClick={() => setResetting(null)}>
                                {s.cancel}
                              </Button>
                            </Buttons>
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        )}
      </div>
      {full && <p className="text-sm text-muted-foreground">{fill(s.adminsMax, { max: data.adminsMax })}</p>}
      <TabFoot>
        <Savebar
          count={count}
          restarts
          busy={busy === 'admins'}
          onDiscard={() => {
            setAdmins(savedAdmins);
            setRefused(false);
          }}
          onSave={() => void saveAdmins()}
        />
      </TabFoot>
    </>
  );
}
