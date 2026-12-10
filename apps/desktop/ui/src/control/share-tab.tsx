import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  GlobeIcon,
  LinkIcon,
  LockIcon,
  LogInIcon,
  LogOutIcon,
  type LucideIcon,
  ServerIcon,
  ShieldCheckIcon,
  ShieldIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { asUiError, type Bridge, type Lang, type ServerPrefs, type ShareState, type ShareStep, type Tailnet, type UiError } from '../lib/bridge';
import { fill, type Strings, useStrings } from '../lib/i18n';
import { Buttons, ErrorPanel, Pill, type Tone, Working } from '../steps';
import { PrefSwitch } from './status-tab';

/** While sharing turns on, its steps change without an event: the tab reads them this often. */
export const SHARE_POLL_MS = 2000;

const CARD = 'rounded-xl bg-card ring-1 ring-border ring-inset';

/** The steps left to the person while sharing turns on, in their order. */
const FLOW = ['login', 'connect', 'approve'] as const;
type FlowStep = (typeof FLOW)[number];
const FLOW_ICONS: Record<FlowStep, LucideIcon> = { login: LogInIcon, connect: ShieldCheckIcon, approve: LockIcon };

const STEP_TONES: Record<ShareStep, Tone> = {
  off: 'off',
  login: 'warn',
  connect: 'warn',
  approve: 'warn',
  working: 'info',
  on: 'ok',
  lost: 'err',
};

const isFlow = (step: ShareStep): step is FlowStep => (FLOW as readonly ShareStep[]).includes(step);

/** A QR code drawn from its rows of `1` (dark) and `0`, dark on white with the quiet zone scanners need. */
export function QrCode({ rows, label, className }: { rows: string[]; label: string; className?: string }) {
  const size = rows.length;
  let d = '';
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) if (row[x] === '1') d += `M${x} ${y}h1v1h-1z`;
  });
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`-4 -4 ${size + 8} ${size + 8}`}
      className={cn('size-40 shrink-0 rounded-md ring-1 ring-border', className)}
      shapeRendering="crispEdges"
    >
      <rect x={-4} y={-4} width={size + 8} height={size + 8} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

/** When the tunnel's key expires, as a local date; "Never" for a key that does not, "—" while unknown. */
export function keyExpiryText(node: Tailnet | null, lang: Lang, s: Strings['server']['share']['account']): string {
  if (!node) return s.unknown;
  if (!node.keyExpiry) return s.never;
  const at = new Date(node.keyExpiry);
  if (Number.isNaN(at.getTime())) return s.unknown;
  return new Intl.DateTimeFormat(lang === 'vi' ? 'vi-VN' : 'en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(at);
}

/** Where the steps of turning on stand: the current one marked, those before it ticked. */
function FlowSteps({ step, s }: { step: FlowStep; s: Strings['server']['share'] }) {
  const at = FLOW.indexOf(step);
  return (
    <ol aria-label={s.stepsLabel} className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      {FLOW.map((k, i) => (
        <li key={k} aria-current={i === at ? 'step' : undefined} className={cn('flex items-center gap-2', i === at && 'font-medium text-foreground')}>
          {i > 0 && <span className="h-px w-6 bg-border" aria-hidden />}
          <span
            className={cn(
              'grid size-[22px] place-items-center rounded-full border border-border font-mono text-xs',
              i === at && 'border-primary bg-primary text-primary-foreground',
              i < at && 'border-transparent bg-ok-bg text-ok',
            )}
            aria-hidden
          >
            {i < at ? <CheckIcon className="size-3" /> : i + 1}
          </span>
          {s.steps[k]}
        </li>
      ))}
    </ol>
  );
}

/** A warning on its tint: an icon, the words, and what to do about it at the right. */
function Notice(props: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg bg-warn-bg px-3 py-2.5 text-sm">
      <TriangleAlertIcon className="size-4 shrink-0 text-warn" aria-hidden />
      <p className="min-w-0 flex-1">{props.children}</p>
      {props.action}
    </div>
  );
}

/**
 * The share tab: sharing the server on the internet through Tailscale Funnel, each step left to the
 * person, then the public address with its QR code; the Tailscale account it runs under with the choice
 * to turn it back on at start; and what sharing means for who sees what. `reload` changes with the
 * server's state.
 */
export function ShareTab(props: {
  bridge: Bridge;
  lang: Lang;
  reload: string;
  prefs: ServerPrefs | null;
  saving: boolean;
  onPrefs: (patch: Partial<ServerPrefs>) => void;
}) {
  const { bridge, lang, prefs } = props;
  const s = useStrings().server.share;
  const id = useId();
  const [share, setShare] = useState<ShareState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiError | null>(null);
  // Which action the error came from, so its retry runs that action again.
  const [failed, setFailed] = useState<'turnOn' | 'signOut' | null>(null);
  const [qr, setQr] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);
  // Signing out asks first, then runs.
  const [asking, setAsking] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const load = useCallback(async () => {
    try {
      setShare(await bridge.shareState());
    } catch (err) {
      setError(asUiError(err));
    }
  }, [bridge]);

  useEffect(() => {
    void load();
  }, [load, props.reload]);

  // Turning on may also run on from before the window opened. Nothing else starts while signing out.
  const inFlight = busy || signingOut || share?.pending === true;
  const moving = inFlight || share?.step === 'working' || share?.step === 'approve';
  useEffect(() => {
    if (!moving) return;
    const timer = window.setInterval(() => void load(), SHARE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [moving, load]);

  const url = share?.step === 'on' ? share.url : null;
  useEffect(() => {
    setCopied(false);
    if (!url) {
      setQr(null);
      return;
    }
    let live = true;
    bridge.shareQr().then(
      (rows) => live && setQr(rows),
      () => live && setQr(null),
    );
    return () => {
      live = false;
    };
  }, [bridge, url]);

  const call = async (f: () => Promise<void>, from: 'turnOn' | 'signOut' | null = null) => {
    setError(null);
    try {
      await f();
    } catch (err) {
      setError(asUiError(err));
      setFailed(from);
    }
    await load();
  };

  const turnOn = async () => {
    setBusy(true);
    await call(bridge.shareOn, 'turnOn');
    setBusy(false);
  };
  // Also ends a wait for a sign-in or an approval; the turning on then resolves on its own.
  const turnOff = () => void call(bridge.shareOff);
  const signOut = async () => {
    setSigningOut(true);
    await call(bridge.shareSignOut, 'signOut');
    setSigningOut(false);
  };
  const retryFailed = () => void (error && failed === 'signOut' ? signOut() : turnOn());

  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch (err) {
      setError(asUiError(err));
    }
  };

  if (!share) {
    return (
      <div className={cn(CARD, 'flex items-center px-4 py-3.5 text-muted-foreground')}>
        <Spinner aria-hidden />
      </div>
    );
  }

  const step = share.step;
  // An app from before the computer was sent leaves it out.
  const node = share.node ?? null;
  const failure = error ?? share.error;
  const openPage = share.hasLink && (
    <Button variant="outline" onClick={() => void bridge.openLink('shareLink')}>
      <ExternalLinkIcon data-icon="inline-start" aria-hidden />
      {s.openPage}
    </Button>
  );
  const retry = (
    <Button disabled={inFlight} onClick={() => void turnOn()}>
      {inFlight && <Spinner aria-hidden />}
      {s.retry}
    </Button>
  );
  const cancel = (
    <Button variant="ghost" disabled={signingOut} onClick={turnOff}>
      {s.cancel}
    </Button>
  );
  const turnOffButton = (
    <Button variant="outline" disabled={signingOut} onClick={turnOff}>
      {s.turnOff}
    </Button>
  );

  const flow = isFlow(step) ? step : null;
  const FlowIcon = flow ? FLOW_ICONS[flow] : null;
  // The approval goes on by itself once given; a sign-in or a computer's approval only while it is awaited.
  const waiting = flow === 'approve' || (flow !== null && inFlight);
  const a = s.account;
  const known = share.signedIn || node !== null;

  return (
    <>
      <section aria-labelledby={`${id}-share`} className={CARD}>
        <div className="flex items-start gap-3 px-4 pt-3.5 pb-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted" aria-hidden>
            <GlobeIcon className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id={`${id}-share`} className="text-h2 font-semibold tracking-tight">
              {s.cardTitle}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">{s.cardBody}</p>
          </div>
          <span role="status">
            <Pill tone={STEP_TONES[step]}>{s.states[step]}</Pill>
          </span>
        </div>

        <div className="flex flex-col gap-3 border-t border-subtle px-4 py-3.5">
          {failure && (
            <ErrorPanel
              error={failure}
              disabled={inFlight}
              onAction={(action) => (action === 'openLogs' ? void bridge.openLink('logs') : retryFailed())}
            />
          )}

          {step === 'off' && (
            <>
              <Notice>{s.public}</Notice>
              <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm">
                {FLOW.map((k) => (
                  <li key={k}>{s.howTo[k]}</li>
                ))}
              </ol>
              <div className="flex flex-wrap items-center gap-3">
                <p className="min-w-0 flex-1 text-sm text-muted-foreground">{s.signInAgain}</p>
                <Button disabled={inFlight} onClick={() => void turnOn()}>
                  {inFlight ? <Spinner data-icon="inline-start" aria-hidden /> : <GlobeIcon data-icon="inline-start" aria-hidden />}
                  {s.turnOn}
                </Button>
              </div>
            </>
          )}

          {step === 'working' && (
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1">
                <Working text={s.working} />
              </div>
              {cancel}
            </div>
          )}

          {flow && FlowIcon && (
            <>
              <FlowSteps step={flow} s={s} />
              <div className="flex items-start gap-4">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-warn-bg text-warn" aria-hidden>
                  <FlowIcon className="size-5" />
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <h3 className="font-medium">{s.stepTitles[flow]}</h3>
                  <p className="text-sm text-muted-foreground">{s[flow]}</p>
                  {waiting && <Working text={s.waiting[flow]} />}
                  <Buttons>
                    {flow === 'login' && (
                      <>
                        {openPage}
                        {inFlight ? cancel : retry}
                      </>
                    )}
                    {flow === 'connect' && (
                      <>
                        {share.hasLink && (
                          <Button variant="outline" onClick={() => void bridge.openLink('shareLink')}>
                            <ExternalLinkIcon data-icon="inline-start" aria-hidden />
                            {s.openMachines}
                          </Button>
                        )}
                        {inFlight ? cancel : retry}
                      </>
                    )}
                    {flow === 'approve' && (
                      <>
                        {openPage}
                        {cancel}
                      </>
                    )}
                  </Buttons>
                </div>
              </div>
            </>
          )}

          {step === 'on' && url && (
            <div className="grid items-start gap-5 md:grid-cols-[auto_minmax(0,1fr)]">
              {qr && (
                <figure className="flex flex-col items-center gap-1.5">
                  <QrCode rows={qr} label={s.qr} className="size-33" />
                  <figcaption className="text-xs text-subtle">{s.qrCaption}</figcaption>
                </figure>
              )}
              <div className="flex min-w-0 flex-col gap-2">
                <p className="text-sm text-muted-foreground">{s.address}</p>
                <p className="selectable font-mono text-lg font-medium break-all">{url}</p>
                <p className="text-sm text-muted-foreground">
                  {s.onNote} {s.signInAgain}
                </p>
                <Buttons>
                  <Button onClick={() => void copy()}>
                    <CopyIcon data-icon="inline-start" aria-hidden />
                    {s.copy}
                  </Button>
                  <Button variant="outline" onClick={() => void bridge.openLink('hub')}>
                    <ExternalLinkIcon data-icon="inline-start" aria-hidden />
                    {s.openPublic}
                  </Button>
                  <span aria-live="polite" className="text-sm text-muted-foreground">
                    {copied && s.copied}
                  </span>
                </Buttons>
              </div>
            </div>
          )}

          {share.keyDays !== null && (
            <Notice
              action={
                <Button variant="outline" onClick={() => void bridge.openLink('tailscaleAdmin')}>
                  {s.openMachines}
                </Button>
              }
            >
              {fill(s.keyDays, { days: share.keyDays })}
            </Notice>
          )}

          {step === 'lost' && (
            <>
              <Working text={s.lostRetrying} />
              <Buttons>
                {turnOffButton}
                {openPage}
                {failure?.action !== 'retry' && retry}
              </Buttons>
            </>
          )}

          {step === 'on' && <Buttons>{turnOffButton}</Buttons>}
        </div>
      </section>

      <div className="grid items-start gap-4 min-[1081px]:grid-cols-2">
        <section aria-labelledby={`${id}-account`} className={CARD}>
          <div className="px-4 pt-3.5 pb-3">
            <h2 id={`${id}-account`} className="text-h2 font-semibold tracking-tight">
              {a.title}
            </h2>
          </div>
          {known ? (
            <dl className="flex flex-col text-sm">
              <div className="flex items-center justify-between gap-4 border-t border-subtle px-4 py-2.5">
                <dt className="font-medium">{a.account}</dt>
                <dd className="selectable min-w-0 truncate text-muted-foreground">{node?.account ?? a.unknown}</dd>
              </div>
              <div className="flex items-center justify-between gap-4 border-t border-subtle px-4 py-2.5">
                <dt className="font-medium">{a.machine}</dt>
                <dd className="selectable min-w-0 truncate font-mono">{node?.machine || a.unknown}</dd>
              </div>
              <div className="flex items-center justify-between gap-4 border-t border-subtle px-4 py-2.5">
                <dt className="font-medium">{a.keyExpiry}</dt>
                <dd className="tabular-nums">{keyExpiryText(node, lang, a)}</dd>
              </div>
            </dl>
          ) : (
            <p className="px-4 pb-3.5 text-sm text-muted-foreground">{a.signedOut}</p>
          )}
          <PrefSwitch
            label={a.shareOnStart}
            body={a.shareOnStartBody}
            checked={prefs?.shareOnStart}
            disabled={!prefs || props.saving}
            onChange={(on) => props.onPrefs({ shareOnStart: on })}
          />
          {share.signedIn && (
            <div className="flex flex-wrap items-center gap-2 border-t border-subtle px-4 py-3">
              <Button variant="outline" onClick={() => void bridge.openLink('tailscaleAdmin')}>
                <ExternalLinkIcon data-icon="inline-start" aria-hidden />
                {a.machines}
              </Button>
              <span className="flex-1" />
              <Button variant="ghost" className="text-err" disabled={inFlight} onClick={() => setAsking(true)}>
                {signingOut ? <Spinner data-icon="inline-start" aria-hidden /> : <LogOutIcon data-icon="inline-start" aria-hidden />}
                {s.signOut}
              </Button>
            </div>
          )}
        </section>

        <section aria-labelledby={`${id}-facts`} className={CARD}>
          <div className="px-4 pt-3.5 pb-3">
            <h2 id={`${id}-facts`} className="text-h2 font-semibold tracking-tight">
              {s.facts.title}
            </h2>
          </div>
          <ul className="flex flex-col gap-3 px-4 pb-4 text-sm text-muted-foreground">
            {(
              [
                [ServerIcon, s.facts.works, s.facts.worksBody],
                [GlobeIcon, s.facts.public, s.facts.publicBody],
                [LockIcon, s.facts.signIn, s.facts.signInBody],
                [LinkIcon, s.facts.links, s.facts.linksBody],
                [ShieldIcon, s.facts.logs, s.facts.logsBody],
              ] as const
            ).map(([Icon, lead, body]) => (
              <li key={lead} className="grid grid-cols-[16px_minmax(0,1fr)] gap-2.5">
                <Icon className="mt-0.5 size-4" aria-hidden />
                <span>
                  <span className="font-medium text-foreground">{lead}</span> {body}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <AlertDialog open={asking} onOpenChange={(open) => setAsking(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{s.signOutTitle}</AlertDialogTitle>
            <AlertDialogDescription>{s.signOutBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{s.cancel}</AlertDialogCancel>
            <Button variant="outline" onClick={() => void bridge.openLink('tailscaleAdmin')}>
              {s.openMachines}
            </Button>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setAsking(false);
                void signOut();
              }}
            >
              {s.signOutConfirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
