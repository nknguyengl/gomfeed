import { ExternalLinkIcon } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { type Account, type Accounts, asUiError, type Bridge, type Lang, type UiError } from './lib/bridge';
import { fill, STRINGS } from './lib/i18n';
import { Buttons, ErrorPanel } from './steps';

const CARD = 'rounded-xl bg-card ring-1 ring-border ring-inset';

type Busy = null | 'admins' | 'reset';

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * The accounts signed up on this server: who is an administrator of the system pages, and a new password
 * for someone locked out, set on a one-time page the browser opens here. Mail is not needed for either.
 * Shown while the server runs: the hub's own commands read the accounts. Each reading runs one and is
 * audited, so `reload` changes when the server starts or settings are saved, not with every upkeep.
 */
export function AccountsSection(props: { bridge: Bridge; lang: Lang; reload: string; onSaved: () => void }) {
  const { bridge, lang } = props;
  const s = STRINGS[lang].server.accounts;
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
  const changed = !sameSet(admins, savedAdmins);
  const full = data !== null && admins.length >= data.adminsMax;

  const saveAdmins = async () => {
    setBusy('admins');
    setError(null);
    setOpened(null);
    setRefused(false);
    try {
      const out = await bridge.saveIntegrations({ admins });
      setRefused(out.issues.length > 0);
      if (out.issues.length === 0) props.onSaved();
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

  return (
    <section aria-labelledby={`${id}-title`} className={CARD}>
      <div className="flex items-start gap-3 px-4 pt-3.5 pb-3">
        <div className="min-w-0 flex-1">
          <h2 id={`${id}-title`} className="text-h2 font-semibold tracking-tight">
            {s.title}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{s.body}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => void bridge.openLink({ guide: 'accounts' })}>
          {s.guide}
          <ExternalLinkIcon data-icon="inline-end" aria-hidden />
        </Button>
      </div>
      {!data && !error && (
        <div className="flex items-center gap-2 border-t border-subtle px-4 py-3.5 text-muted-foreground">
          <Spinner aria-hidden />
        </div>
      )}
      {data && data.accounts.length === 0 && <p className="border-t border-subtle px-4 py-3.5 text-sm text-muted-foreground">{s.none}</p>}
      {data && data.accounts.length > 0 && (
        <ul className="border-t border-subtle [&>li+li]:border-t [&>li+li]:border-subtle">
          {data.accounts.map((a) => {
            const admin = admins.includes(a.id);
            return (
              <li key={a.id} className="flex min-h-11 flex-col justify-center gap-2 px-4 py-1.5">
                <div className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="selectable truncate">{a.email}</p>
                    <p className="truncate text-sm text-muted-foreground">
                      {a.name} · {fill(s.workspaces, { count: a.workspaces })}
                    </p>
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={admin}
                      disabled={busy !== null || (!admin && full)}
                      onChange={(e) => setAdmins((list) => (e.target.checked ? [...list, a.id] : list.filter((x) => x !== a.id)))}
                    />
                    {s.admin}
                  </label>
                  <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => setResetting(a)}>
                    {s.reset}
                  </Button>
                </div>
                {resetting?.id === a.id && (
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
                )}
              </li>
            );
          })}
        </ul>
      )}
      {(error || opened || changed || full || refused) && (
        <div className="flex flex-col gap-2.5 border-t border-subtle px-4 py-3.5">
          {error && <ErrorPanel error={error} disabled={busy !== null} onAction={(a) => (a === 'openLogs' ? void bridge.openLink('logs') : void load().then(() => setError(null)))} />}
          <div aria-live="polite" className="text-sm text-muted-foreground empty:hidden">
            {busy === 'reset' && <Spinner aria-hidden />}
            {opened && fill(s.resetOpened, { email: opened.email })}
          </div>
          {refused && <p className="text-sm text-err">{s.adminsRefused}</p>}
          {changed && busy === null && <p className="text-sm text-warn">{STRINGS[lang].server.integrations.restartNote}</p>}
          {full && <p className="text-sm text-muted-foreground">{fill(s.adminsMax, { max: data.adminsMax })}</p>}
          {changed && (
            <Buttons>
              <Button disabled={busy !== null} onClick={() => void saveAdmins()}>
                {busy === 'admins' && <Spinner aria-hidden />}
                {s.saveAdmins}
              </Button>
            </Buttons>
          )}
        </div>
      )}
    </section>
  );
}
