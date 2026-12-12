import { CheckIcon, ChevronDownIcon, CircleAlertIcon, CopyIcon, FolderIcon, MoveRightIcon, TriangleAlertIcon } from 'lucide-react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { type Action, asUiError, type Bridge, type FinishResult, type ProfileLogin, type UiError, type Verdict } from './lib/bridge';
import { copyReport, useAppVersion } from './lib/error-report';
import { errorText, useStrings } from './lib/i18n';

/** What runs now; the buttons that would start something else are off meanwhile. */
export type Busy = null | 'checking' | 'install' | 'login' | 'finish' | 'writes';

/** The networks the agent recognizes a login for, in its own order (apps/agent doctor.ts). */
export const NETWORKS = ['Facebook', 'Instagram', 'Threads', 'X', 'Reddit', 'TikTok'] as const;
/** The networks step reads the profile's window this often while it is on screen. */
export const NETWORKS_POLL_MS = 3000;

export function Working({ text }: { text: string }) {
  return (
    <p className="flex items-center gap-2 text-muted-foreground">
      <Spinner aria-label={text} />
      {text}
    </p>
  );
}

export function Buttons({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}

/**
 * The window's page: a headline and the line under it, the content, and the app's version at the foot.
 * `overlay` is for a page shown under the server window's see-through title bar on macOS: a strip
 * clear of the window buttons, by which the window moves.
 */
export function Frame(props: {
  headline: string;
  subline: string;
  loading: boolean;
  version: string | null;
  overlay?: boolean;
  /** A short line at the left of the foot, in the height the foot always keeps. */
  notice?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <main className="flex h-svh flex-col overflow-hidden bg-background">
      {props.overlay && <div data-tauri-drag-region className="h-8 flex-none" />}
      <div className="flex min-h-0 flex-1 flex-col px-7 pt-5">
        <header className="min-h-[58px] flex-none" aria-live="polite">
          <h1 className="flex items-center gap-2.5 text-h1 font-semibold tracking-tight text-balance tabular-nums">
            {props.loading && <Spinner className="size-5" aria-hidden />}
            {props.headline}
          </h1>
          <p className="mt-1 max-w-[68ch] text-muted-foreground tabular-nums">{props.subline}</p>
        </header>
        {props.children}
      </div>
      <footer className="flex h-6 flex-none items-center justify-end gap-3 px-7 text-xs text-muted-foreground tabular-nums">
        {props.notice && <div className="mr-auto flex min-w-0">{props.notice}</div>}
        <span className="shrink-0">{props.version && `Gomfeed ${props.version}`}</span>
      </footer>
    </main>
  );
}

export type Tone = 'ok' | 'warn' | 'err' | 'info' | 'off';
const TONES: Record<Tone, string> = {
  ok: 'bg-ok-bg text-ok',
  warn: 'bg-warn-bg text-warn',
  err: 'bg-err-bg text-err',
  info: 'bg-tone-info-bg text-tone-info',
  off: 'bg-off-bg text-off',
};

/** A status word on its tint, led by a dot of the same colour unless `dot` is false. */
export function Pill({ tone, dot = true, children }: { tone: Tone; dot?: boolean; children: ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-full px-2 text-xs whitespace-nowrap tabular-nums',
        dot && 'before:size-[5px] before:rounded-full before:bg-current',
        TONES[tone],
      )}
    >
      {children}
    </span>
  );
}

/** The app icon, an arrow and the Applications folder: what to drag where. */
export function MovePicture() {
  return (
    <div className="flex items-center justify-center gap-9 rounded-xl bg-card px-4 py-11 ring-1 ring-border ring-inset" aria-hidden>
      <span className="flex w-28 flex-col items-center gap-2.5 text-sm font-medium">
        <svg viewBox="0 0 1024 1024" className="size-16">
          <path d="M280 0H744C954 0 1024 70 1024 280V744C1024 954 954 1024 744 1024H280C70 1024 0 954 0 744V280C0 70 70 0 280 0Z" fill="var(--brand)" />
          <path d="M742 512A230 230 0 1 1 609.2 303.5" fill="none" stroke="var(--brand-on)" strokeWidth="120" strokeLinecap="round" />
          <circle cx="512" cy="512" r="78" fill="var(--brand-on)" />
        </svg>
        Gomfeed
      </span>
      <MoveRightIcon className="mb-7 size-6 text-muted-foreground" />
      <span className="flex w-28 flex-col items-center gap-2.5 text-sm font-medium">
        <FolderIcon className="size-16 stroke-[1.25] text-muted-foreground" />
        Applications
      </span>
    </div>
  );
}

/** The muted note a cancelled install or login leaves beside its button: not an error. */
function Cancelled({ show }: { show: boolean }) {
  const s = useStrings();
  return show ? <span className="text-sm text-muted-foreground">{s.errors.cancelled}</span> : null;
}

export function ChromeStep({ busy, blocked, onDownload, onRetry }: { busy: Busy; blocked: boolean; onDownload: () => void; onRetry: () => void }) {
  const s = useStrings();
  return (
    <>
      <p>{s.chrome.body}</p>
      {busy === 'checking' && <Working text={s.app.working} />}
      <Buttons>
        <Button variant={blocked ? 'outline' : 'default'} onClick={onDownload}>
          {s.chrome.download}
        </Button>
        <Button variant="outline" disabled={busy !== null} onClick={onRetry}>
          {s.app.retry}
        </Button>
      </Buttons>
    </>
  );
}

export function InstallStep(props: {
  verdict: Verdict;
  busy: Busy;
  log: string[];
  blocked: boolean;
  cancelled: boolean;
  onInstall: () => void;
  onCancel: () => void;
}) {
  const s = useStrings();
  const update = props.verdict === 'tooOld' || props.verdict === 'older';
  const installing = props.busy === 'install';
  return (
    <>
      <p>{update ? s.install.updateBody : s.install.body}</p>
      {installing ? (
        <>
          <Working text={s.install.running} />
          <Buttons>
            <Button variant="outline" onClick={props.onCancel}>
              {s.app.cancel}
            </Button>
          </Buttons>
        </>
      ) : (
        !props.blocked && (
          <Buttons>
            <Button disabled={props.busy !== null} onClick={props.onInstall}>
              {update ? s.install.update : s.install.start}
            </Button>
            <Cancelled show={props.cancelled} />
          </Buttons>
        )
      )}
      {/* A failed install's error panel folds the log's last lines under its own details. */}
      {props.log.length > 0 && !props.blocked && <LogLines lines={props.log} />}
    </>
  );
}

function LogLines({ lines }: { lines: string[] }) {
  const s = useStrings();
  const text = lines.join('\n');
  return (
    <DetailsDisclosure detail={text} copyLabel={s.app.copy}>
      {/* Three whole lines: the top and bottom space is a transparent border, so scrolling never
          shows half a line at an edge. */}
      <pre className="selectable max-h-[calc(1rem+4.8em)] overflow-auto rounded-lg border-y-8 border-transparent bg-card px-3 font-mono text-xs leading-[1.6] tracking-normal whitespace-pre-wrap ring-1 ring-border ring-inset [overflow-wrap:anywhere]">
        {text}
      </pre>
    </DetailsDisclosure>
  );
}

export function LoginStep(props: {
  busy: Busy;
  waiting: boolean;
  blocked: boolean;
  cancelled: boolean;
  /** The Gomfeed address field of a member; null on the computer that runs Gomfeed. */
  address: string | null;
  onAddress: (address: string) => void;
  onLogin: () => void;
  onReopen: () => void;
  onCancel: () => void;
}) {
  const s = useStrings();
  const loggingIn = props.busy === 'login';
  const asked = props.address !== null;
  const id = useId();
  return (
    <>
      <p>{asked ? s.login.body : s.login.serverBody}</p>
      {asked && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-address`} className="text-sm font-medium">
            {s.login.address}
          </label>
          <Input
            id={`${id}-address`}
            aria-describedby={`${id}-hint`}
            type="url"
            inputMode="url"
            autoComplete="url"
            spellCheck={false}
            placeholder="https://gomfeed.tail1234.ts.net"
            value={props.address ?? ''}
            disabled={props.busy !== null}
            onChange={(e) => props.onAddress(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && props.busy === null) props.onLogin();
            }}
          />
          <p id={`${id}-hint`} className="text-sm text-muted-foreground">
            {s.login.addressHint}
          </p>
        </div>
      )}
      {loggingIn ? (
        <>
          <Working text={props.waiting ? s.login.waiting : s.app.working} />
          <Buttons>
            <Button variant="outline" disabled={!props.waiting} onClick={props.onReopen}>
              {s.login.reopen}
            </Button>
            <Button variant="ghost" onClick={props.onCancel}>
              {s.app.cancel}
            </Button>
          </Buttons>
        </>
      ) : (
        !props.blocked && (
          <Buttons>
            <Button disabled={props.busy !== null} onClick={props.onLogin}>
              {s.login.start}
            </Button>
            <Cancelled show={props.cancelled} />
          </Buttons>
        )
      )}
    </>
  );
}

export function NetworksStep(props: {
  bridge: Bridge;
  initial: ProfileLogin | null;
  busy: Busy;
  blocked: boolean;
  onError: (e: UiError) => void;
  onContinue: () => void;
  onSkip: () => void;
}) {
  const s = useStrings();
  const { bridge, onError } = props;
  const [login, setLogin] = useState<ProfileLogin | null>(props.initial);
  const [opening, setOpening] = useState(false);
  const [skipping, setSkipping] = useState(false);

  // Read the profile's window while the step is on screen, never after.
  useEffect(() => {
    let live = true;
    const timer = window.setInterval(() => {
      bridge.profileStatus().then(
        (p) => live && setLogin(p),
        () => {},
      );
    }, NETWORKS_POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [bridge]);

  const open = async () => {
    setOpening(true);
    try {
      await bridge.openProfile();
    } catch (err) {
      onError(asUiError(err));
    } finally {
      setOpening(false);
    }
  };

  if (skipping) {
    return (
      <div className="flex flex-col gap-2.5 rounded-lg bg-warn-bg p-3">
        <p className="flex items-start gap-2 text-warn">
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          {s.networks.skipWarning}
        </p>
        <Buttons>
          <Button variant="outline" disabled={props.busy !== null} onClick={props.onSkip}>
            {s.networks.confirmSkip}
          </Button>
          <Button variant="ghost" onClick={() => setSkipping(false)}>
            {s.networks.back}
          </Button>
        </Buttons>
      </div>
    );
  }

  // null: the window is closed or unreadable; an empty list: open, but no account seen yet.
  const seen = login?.networks ?? null;
  const any = !!seen?.length;
  return (
    <>
      <p>{s.networks.body}</p>
      <ul className="grid grid-cols-2 gap-x-7 border-y border-border py-1" aria-live="polite">
        {NETWORKS.map((name) => {
          const ok = seen?.includes(name) ?? false;
          return (
            <li key={name} className="flex h-7 items-center justify-between gap-2 font-medium">
              <span>{name}</span>
              <Pill tone={ok ? 'ok' : 'off'}>{ok ? s.networks.seen : seen === null ? s.networks.unknown : s.networks.notSeen}</Pill>
            </li>
          );
        })}
      </ul>
      {seen === null ? <p className="text-sm text-muted-foreground">{s.networks.closed}</p> : !any && <Working text={s.networks.waiting} />}
      <Buttons>
        <Button variant={seen === null && !props.blocked ? 'default' : 'outline'} disabled={opening || props.busy !== null} onClick={() => void open()}>
          {opening && <Spinner data-icon="inline-start" />}
          {s.networks.open}
        </Button>
        <Button variant={any && !props.blocked ? 'default' : 'outline'} disabled={!any || props.busy !== null} onClick={props.onContinue}>
          {s.app.continue}
        </Button>
        <Button variant="ghost" className="ml-auto" disabled={props.busy !== null} onClick={() => setSkipping(true)}>
          {s.networks.skip}
        </Button>
      </Buttons>
    </>
  );
}

export function FinishStep(props: {
  busy: Busy;
  result: FinishResult | null;
  blocked: boolean;
  onRetry: () => void;
  onFix: (fix: CheckFix) => void;
  onOpenHub: () => void;
  onClose: () => void;
}) {
  const s = useStrings();
  const { result } = props;
  if (props.busy === 'finish' || !result) return props.blocked ? null : <Working text={s.finish.checking} />;
  const failed = result.checks.filter((c) => c.status === 'fail');
  const warned = result.checks.filter((c) => c.status === 'warn');
  return (
    <>
      {result.started ? (
        <Running />
      ) : (
        <>
          <p>{s.finish.failed}</p>
          <CheckList checks={failed} disabled={props.busy !== null} onFix={props.onFix} />
        </>
      )}
      {warned.length > 0 && (
        <>
          <p className="text-sm text-muted-foreground">{s.finish.warn}</p>
          <CheckList checks={warned} disabled={props.busy !== null} onFix={props.onFix} />
        </>
      )}
      {result.started ? (
        <DoneButtons onOpenHub={props.onOpenHub} onClose={props.onClose} />
      ) : (
        !props.blocked && (
          <Buttons>
            <Button disabled={props.busy !== null} onClick={props.onRetry}>
              {s.app.retry}
            </Button>
          </Buttons>
        )
      )}
    </>
  );
}

function Running() {
  const s = useStrings();
  return (
    <p className="flex items-start gap-2 text-ok">
      <CheckIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
      {s.finish.ok}
    </p>
  );
}

function DoneButtons({ onOpenHub, onClose }: { onOpenHub: () => void; onClose: () => void }) {
  const s = useStrings();
  return (
    <Buttons>
      <Button onClick={onOpenHub}>{s.tray.openHub}</Button>
      <Button variant="outline" onClick={onClose}>
        {s.app.close}
      </Button>
    </Buttons>
  );
}

/** The doctor's check names (apps/agent doctor.ts), in the words the window uses for them. */
export type CheckKey = 'install' | 'selfUpdate' | 'config' | 'writes' | 'credentials' | 'hub' | 'chrome' | 'profile' | 'profileLogin' | 'other';
/** What fixes a check: one of the error actions, or opening the Chrome window to sign in there. */
export type CheckFix = Action | 'openProfile';

const CHECK_FIX: Record<CheckKey, CheckFix | null> = {
  install: 'reinstall',
  selfUpdate: 'reinstall',
  config: 'loginAgain',
  writes: null,
  credentials: 'loginAgain',
  // The step's own "Try again" button covers these.
  hub: null,
  other: null,
  chrome: 'installChrome',
  profile: 'openProfile',
  profileLogin: 'openProfile',
};

/** A check's name without the profile's own name in it: `profile Work login` is `profileLogin`. */
export function checkKey(name: string): CheckKey {
  if (/^profile .+ login$/.test(name)) return 'profileLogin';
  if (name.startsWith('profile ')) return 'profile';
  if (name === 'self-update') return 'selfUpdate';
  const known: readonly string[] = ['install', 'config', 'writes', 'credentials', 'hub', 'chrome'];
  return known.includes(name) ? (name as CheckKey) : 'other';
}

export function CheckList({ checks, disabled, onFix }: { checks: FinishResult['checks']; disabled: boolean; onFix: (fix: CheckFix) => void }) {
  const s = useStrings();
  return (
    <ul className="flex flex-col gap-3">
      {checks.map((c) => {
        const key = checkKey(c.name);
        const fix = CHECK_FIX[key];
        const words = s.finish.checks[key];
        return (
          <li key={c.name} className="flex items-start gap-2">
            {c.status === 'fail' ? (
              <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-err" aria-hidden />
            ) : (
              <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <span>{c.status === 'fail' ? words.fail : words.warn}</span>
              {fix && (
                <Buttons>
                  <Button variant="outline" size="sm" disabled={disabled} onClick={() => onFix(fix)}>
                    {fix === 'openProfile' ? s.finish.openChrome : s.actions[fix]}
                  </Button>
                </Buttons>
              )}
              {c.detail && <DetailsDisclosure code={c.name} detail={c.detail} />}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function DoneStep({ onOpenHub, onClose }: { onOpenHub: () => void; onClose: () => void }) {
  return (
    <>
      <Running />
      <DoneButtons onOpenHub={onOpenHub} onClose={onClose} />
    </>
  );
}

/** "Turn posting comments on?": asked whenever the tray's posting item would turn it on. */
export function WritesConfirm({ busy, blocked, onAnswer }: { busy: Busy; blocked: boolean; onAnswer: (accept: boolean) => void }) {
  const s = useStrings();
  const turningOn = busy === 'writes';
  return (
    <Buttons>
      {!blocked && (
        <Button disabled={busy !== null} onClick={() => onAnswer(true)}>
          {turningOn && <Spinner data-icon="inline-start" />}
          {s.writes.accept}
        </Button>
      )}
      <Button variant="outline" disabled={turningOn} onClick={() => onAnswer(false)}>
        {s.app.cancel}
      </Button>
    </Buttons>
  );
}

/**
 * Technical words folded away: a toggle, then what went wrong in small type and a button that copies
 * it with the app's version, the computer and the time, for whoever helps the member. Nothing of it is
 * on the page until it is opened. `children` replaces the plain block, for a richer view of the same text.
 */
export function DetailsDisclosure(props: {
  code?: string;
  detail: string;
  /** Without it, the copy button is left out (the panel above already offers it). */
  copyLabel?: string | null;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children?: ReactNode;
  className?: string;
}) {
  const s = useStrings();
  const [ownOpen, setOwnOpen] = useState(false);
  const open = props.open ?? ownOpen;
  const setOpen = props.onOpenChange ?? setOwnOpen;
  const copyLabel = props.copyLabel === undefined ? s.actions.copyDetails : props.copyLabel;
  return (
    <Collapsible open={open} onOpenChange={setOpen} className={cn('flex flex-col gap-2', props.className)}>
      <Buttons>
        <CollapsibleTrigger render={<Button variant="ghost" size="sm" />}>
          <ChevronDownIcon className={cn('transition-transform duration-200 ease-(--ease)', open && 'rotate-180')} aria-hidden />
          {open ? s.app.hideLog : s.app.showLog}
        </CollapsibleTrigger>
        {open && copyLabel && <CopyDetailsButton code={props.code} detail={props.detail} label={copyLabel} variant="ghost" />}
      </Buttons>
      <CollapsibleContent>
        {props.children ?? (
          <pre className="selectable max-h-48 overflow-auto rounded-lg bg-card px-3 py-2 font-mono text-xs leading-[1.6] tracking-normal whitespace-pre-wrap text-muted-foreground ring-1 ring-border ring-inset [overflow-wrap:anywhere]">
            {props.code ? `${props.code}\n${props.detail}` : props.detail}
          </pre>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Copies the error report; its label says when it worked or that the computer refused. */
export function CopyDetailsButton(props: {
  code?: string;
  detail: string;
  label: string;
  variant?: 'default' | 'ghost' | 'outline';
  disabled?: boolean;
}) {
  const s = useStrings();
  const version = useAppVersion();
  const [done, setDone] = useState<null | 'copied' | 'failed'>(null);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(null), 2600);
    return () => clearTimeout(t);
  }, [done]);
  const copy = async () => setDone((await copyReport({ code: props.code, detail: props.detail }, version)) ? 'copied' : 'failed');
  return (
    <Button variant={props.variant ?? 'default'} size={props.variant === 'ghost' ? 'sm' : 'default'} disabled={props.disabled} onClick={() => void copy()}>
      {done === 'copied' ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      {done === 'copied' ? s.app.copied : done === 'failed' ? s.app.copyFailed : props.label}
    </Button>
  );
}

/**
 * One message and its recovery as the one primary button. An error the member cannot fix offers to copy
 * its details instead; the code and the agent's own words stay folded under "details".
 */
export function ErrorPanel({ error, disabled, onAction }: { error: UiError; disabled: boolean; onAction: (a: Action) => void }) {
  const s = useStrings();
  const copies = error.action === 'copyDetails';
  return (
    <div role="alert" className="flex flex-col gap-2.5 rounded-lg bg-err-bg p-3">
      <p className="flex items-start gap-2 text-err">
        <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
        {errorText(s, error.key)}
      </p>
      <Buttons>
        {copies ? (
          <CopyDetailsButton code={error.code} detail={error.detail} label={s.actions.copyDetails} disabled={disabled} />
        ) : (
          <Button disabled={disabled} onClick={() => onAction(error.action)}>
            {s.actions[error.action]}
          </Button>
        )}
      </Buttons>
      {error.detail && <DetailsDisclosure code={error.code} detail={error.detail} copyLabel={copies ? null : undefined} />}
    </div>
  );
}
