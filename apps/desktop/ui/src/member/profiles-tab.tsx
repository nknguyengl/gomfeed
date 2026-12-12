import { ExternalLinkIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { Confirm } from '../control/status-tab';
import { asUiError, type Bridge, type MemberProfile, type MemberState, type UiError } from '../lib/bridge';
import { fill, type Strings, useStrings } from '../lib/i18n';
import { DetailsDisclosure, ErrorPanel, Pill } from '../steps';
import { CARD } from './shared';

/** The agent's rule for a profile's name (`ProfileName` in the contracts); the agent checks it again, with what a folder may not be called. */
const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;

/** Why `name` cannot be added, in the window's words, or null when the agent may take it. */
export function nameProblem(s: Strings, name: string, profiles: MemberProfile[]): string | null {
  const p = s.member.profiles;
  if (!PROFILE_NAME.test(name)) return p.invalid;
  if (profiles.some((x) => x.name.toLowerCase() === name.toLowerCase())) return p.exists;
  return null;
}

/** The agent refused a name: said in the window's words, the agent's own under Details. */
function refusal(s: Strings, error: UiError): string | null {
  if (error.code !== 'BAD_INPUT') return null;
  const p = s.member.profiles;
  if (error.detail.includes('already')) return p.exists;
  if (error.detail.includes('at most')) return p.tooMany;
  return p.invalid;
}

type Busy = null | 'add' | { removing: string };

/** The Chrome windows this computer reads with, each with its own social logins: open, add, remove. */
export function ProfilesTab(props: { bridge: Bridge; state: MemberState; onChanged: () => void }) {
  const { bridge, state } = props;
  const s = useStrings();
  const p = s.member.profiles;
  const id = useId();
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [addError, setAddError] = useState<UiError | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const profiles = state.profiles;
  const only = profiles.length <= 1;
  const typed = name.trim();
  const problem = typed ? nameProblem(s, typed, profiles) : null;
  const shownProblem = tried || typed ? problem : null;

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!typed || problem) return;
    setBusy('add');
    setAddError(null);
    setAdded(null);
    try {
      await bridge.addProfile(typed);
      setAdded(typed);
      setName('');
      setTried(false);
    } catch (err) {
      setAddError(asUiError(err));
    } finally {
      setBusy(null);
      props.onChanged();
    }
  };

  const remove = async (profile: string) => {
    setBusy({ removing: profile });
    setError(null);
    setAdded(null);
    try {
      await bridge.removeProfile(profile);
    } catch (err) {
      setError(asUiError(err));
    } finally {
      setBusy(null);
      props.onChanged();
    }
  };

  const open = (profile: string) => {
    setError(null);
    void bridge.openProfileNamed(profile).catch((err: unknown) => setError(asUiError(err)));
  };

  const refused = addError && refusal(s, addError);

  return (
    <>
      <section aria-labelledby={`${id}-list`} className={cn(CARD, 'overflow-hidden')}>
        <div className="px-4 pt-3.5 pb-3">
          <h2 id={`${id}-list`} className="text-h2 font-semibold tracking-tight">
            {p.title}
          </h2>
        </div>
        <ul aria-labelledby={`${id}-list`} className="border-t border-subtle [&>li+li]:border-t [&>li+li]:border-subtle">
          {profiles.map((profile, i) => {
            const isRemoving = typeof busy === 'object' && busy?.removing === profile.name;
            return (
              <li key={profile.name} className="flex items-center gap-4 px-4 py-3">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium">{profile.name === 'Default' ? s.tray.defaultProfile : profile.name}</span>
                    {profile.windowOpen && <Pill tone="info">{p.windowOpen}</Pill>}
                  </div>
                  <Networks s={s} profile={profile} />
                </div>
                <Button variant="outline" disabled={busy !== null} onClick={() => open(profile.name)}>
                  <ExternalLinkIcon data-icon="inline-start" aria-hidden />
                  {p.open}
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy !== null || only}
                  aria-describedby={only ? `${id}-only` : undefined}
                  onClick={() => setRemoving(profile.name)}
                >
                  {isRemoving ? <Spinner data-icon="inline-start" aria-hidden /> : <Trash2Icon data-icon="inline-start" aria-hidden />}
                  {p.remove}
                </Button>
              </li>
            );
          })}
        </ul>
        {only && (
          <p id={`${id}-only`} className="border-t border-subtle px-4 py-2.5 text-sm text-muted-foreground">
            {p.lastHint}
          </p>
        )}
        {error && (
          <div className="border-t border-subtle px-4 py-3">
            <ErrorPanel error={error} disabled={busy !== null} onAction={() => setError(null)} />
          </div>
        )}
      </section>

      <section aria-labelledby={`${id}-add`} className={CARD}>
        <form onSubmit={(e) => void add(e)} className="flex flex-col gap-3 px-4 py-3.5">
          <div>
            <h2 id={`${id}-add`} className="text-h2 font-semibold tracking-tight">
              {p.add}
            </h2>
            <p id={`${id}-add-help`} className="mt-0.5 text-sm text-muted-foreground">
              {p.addHelp}
            </p>
          </div>
          <div className="flex items-start gap-2">
            <div className="flex max-w-sm min-w-0 flex-1 flex-col gap-1.5">
              <Input
                aria-labelledby={`${id}-add`}
                aria-describedby={`${id}-add-help${shownProblem ? ` ${id}-add-problem` : ''}`}
                aria-invalid={shownProblem ? true : undefined}
                placeholder={p.addPlaceholder}
                value={name}
                maxLength={64}
                disabled={busy !== null}
                onChange={(e) => {
                  setName(e.target.value);
                  setAddError(null);
                  setAdded(null);
                }}
              />
              {shownProblem && (
                <p id={`${id}-add-problem`} className="text-sm text-err">
                  {shownProblem}
                </p>
              )}
            </div>
            <Button type="submit" disabled={busy !== null}>
              {busy === 'add' ? <Spinner data-icon="inline-start" aria-hidden /> : <PlusIcon data-icon="inline-start" aria-hidden />}
              {p.addAction}
            </Button>
          </div>
          {added && (
            <p role="status" className="text-sm text-ok">
              {fill(p.added, { name: added })}
            </p>
          )}
          {addError &&
            (refused ? (
              <div className="flex flex-col gap-1">
                <p className="text-sm text-err">{refused}</p>
                <DetailsDisclosure code={addError.code} detail={addError.detail} />
              </div>
            ) : (
              <ErrorPanel error={addError} disabled={busy !== null} onAction={() => setAddError(null)} />
            ))}
        </form>
      </section>

      <Confirm
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={fill(p.removeTitle, { name: removing ?? '' })}
        body={p.removeBody}
        action={p.removeAction}
        destructive
        onConfirm={() => {
          if (removing) void remove(removing);
          setRemoving(null);
        }}
      />
    </>
  );
}

/** The networks a profile's open window is logged in to, or why they are not known. */
function Networks({ s, profile }: { s: Strings; profile: MemberProfile }) {
  const p = s.member.profiles;
  if (!profile.chromeProfile) return <p className="text-sm text-muted-foreground">{p.neverOpened}</p>;
  if (profile.networks === null) return <p className="text-sm text-muted-foreground">{p.closed}</p>;
  if (profile.networks.length === 0) return <p className="text-sm text-warn">{p.noNetworks}</p>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {profile.networks.map((network) => (
        <Pill key={network} tone="ok" dot={false}>
          {network}
        </Pill>
      ))}
    </div>
  );
}
