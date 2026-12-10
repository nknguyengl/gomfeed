import { useCallback, useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { asUiError, type Bridge, type Lang, type ShareState, type UiError } from './lib/bridge';
import { fill, STRINGS } from './lib/i18n';
import { Buttons, ErrorPanel, Working } from './steps';

/** While sharing turns on, its steps change without an event: the card reads them this often. */
export const SHARE_POLL_MS = 2000;

const CARD = 'rounded-xl bg-card ring-1 ring-border ring-inset';

/** A QR code drawn from its rows of `1` (dark) and `0`, dark on white with the quiet zone scanners need. */
export function QrCode({ rows, label }: { rows: string[]; label: string }) {
  const size = rows.length;
  let d = '';
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) if (row[x] === '1') d += `M${x} ${y}h1v1h-1z`;
  });
  return (
    <svg role="img" aria-label={label} viewBox={`-4 -4 ${size + 8} ${size + 8}`} className="size-40 shrink-0 rounded-md" shapeRendering="crispEdges">
      <rect x={-4} y={-4} width={size + 8} height={size + 8} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

/**
 * Sharing the server on the internet through Tailscale Funnel: each step left to the person, then the
 * public address with a copy button and a QR code. `reload` changes when the server's state changes.
 */
export function ShareSection(props: { bridge: Bridge; lang: Lang; reload: string }) {
  const { bridge, lang } = props;
  const s = STRINGS[lang].server.share;
  const id = useId();
  const [share, setShare] = useState<ShareState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiError | null>(null);
  // Which action the error came from, so its retry runs that action again.
  const [failed, setFailed] = useState<'turnOn' | 'signOut' | null>(null);
  const [qr, setQr] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);
  // Signing out asks first, then runs.
  const [signOutStep, setSignOutStep] = useState<null | 'ask' | 'busy'>(null);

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
  const signingOut = signOutStep === 'busy';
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
    setSignOutStep('busy');
    await call(bridge.shareSignOut, 'signOut');
    setSignOutStep(null);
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

  if (!share) return null;
  const step = share.step;
  const failure = error ?? share.error;
  const openPage = share.hasLink && (
    <Button variant="outline" onClick={() => void bridge.openLink('shareLink')}>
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

  return (
    <section aria-labelledby={`${id}-share`} className={`${CARD} flex flex-col gap-3 px-4 py-3.5`}>
      <div>
        <h2 id={`${id}-share`} className="text-h2 font-semibold tracking-tight">
          {s.title}
        </h2>
        <p className="mt-0.5 text-sm text-muted-foreground">{s.body}</p>
      </div>

      {failure && (
        <ErrorPanel
          error={failure}
          disabled={inFlight}
          onAction={(action) => (action === 'openLogs' ? void bridge.openLink('logs') : retryFailed())}
        />
      )}

      {(step === 'off' || step === 'on') && <p className="text-sm text-warn">{s.public}</p>}

      {step === 'on' && url && (
        <div className="flex flex-wrap items-center gap-4">
          {qr && <QrCode rows={qr} label={s.qr} />}
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <p className="text-sm font-medium">{s.address}</p>
            <p className="selectable text-sm break-all text-muted-foreground">{url}</p>
            <Buttons>
              <Button variant="outline" onClick={() => void copy()}>
                {s.copy}
              </Button>
              <span aria-live="polite" className="text-sm text-muted-foreground">
                {copied && s.copied}
              </span>
            </Buttons>
          </div>
        </div>
      )}

      {share.keyDays !== null && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 text-sm text-warn">{fill(s.keyDays, { days: share.keyDays })}</p>
          <Button variant="outline" onClick={() => void bridge.openLink('tailscaleAdmin')}>
            {s.openMachines}
          </Button>
        </div>
      )}

      {step === 'login' && <p className="text-sm">{s.login}</p>}
      {step === 'connect' && <p className="text-sm">{s.connect}</p>}
      {step === 'approve' && <Working text={s.approve} />}
      {step === 'working' && <Working text={s.working} />}

      <Buttons>
        {step === 'off' && (
          <Button disabled={inFlight} onClick={() => void turnOn()}>
            {inFlight && <Spinner aria-hidden />}
            {s.turnOn}
          </Button>
        )}
        {step === 'login' && (
          <>
            {openPage}
            {inFlight ? cancel : retry}
          </>
        )}
        {step === 'connect' && (
          <>
            {share.hasLink && (
              <Button variant="outline" onClick={() => void bridge.openLink('shareLink')}>
                {s.openMachines}
              </Button>
            )}
            {inFlight ? cancel : retry}
          </>
        )}
        {step === 'approve' && (
          <>
            {openPage}
            {cancel}
          </>
        )}
        {step === 'working' && cancel}
        {step === 'lost' && (
          <>
            {openPage}
            {failure?.action !== 'retry' && retry}
            <Button variant="outline" disabled={signingOut} onClick={turnOff}>
              {s.turnOff}
            </Button>
          </>
        )}
        {step === 'on' && (
          <Button variant="outline" disabled={signingOut} onClick={turnOff}>
            {s.turnOff}
          </Button>
        )}
      </Buttons>

      {(step === 'off' || step === 'on') && <p className="text-sm text-muted-foreground">{s.signInAgain}</p>}

      {share.signedIn && signOutStep === null && (
        <Buttons>
          <Button variant="ghost" disabled={inFlight} onClick={() => setSignOutStep('ask')}>
            {s.signOut}
          </Button>
        </Buttons>
      )}
      {signOutStep !== null && (
        <div role="alertdialog" aria-labelledby={`${id}-signout`} className="flex flex-col gap-2 rounded-lg bg-warn-bg p-3">
          <p id={`${id}-signout`} className="text-sm">
            {s.signOutBody}
          </p>
          <Buttons>
            <Button variant="destructive" disabled={inFlight} onClick={() => void signOut()}>
              {signingOut && <Spinner aria-hidden />}
              {s.signOutConfirm}
            </Button>
            <Button variant="outline" onClick={() => void bridge.openLink('tailscaleAdmin')}>
              {s.openMachines}
            </Button>
            <Button variant="ghost" disabled={signingOut} onClick={() => setSignOutStep(null)}>
              {s.cancel}
            </Button>
          </Buttons>
        </div>
      )}
    </section>
  );
}
