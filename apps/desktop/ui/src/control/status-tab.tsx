import { ChevronDownIcon, CopyIcon, ExternalLinkIcon, FileTextIcon, RotateCwIcon, Settings2Icon, SquareIcon } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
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
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import {
  asUiError,
  type Bridge,
  type Health,
  type Lang,
  type LogLevel,
  type ServerPart,
  type ServerPrefs,
  type ServerState,
  type UiError,
  type WizardState,
} from '../lib/bridge';
import { toastError, useAppVersion } from '../lib/error-report';
import { fill, type Strings, useStrings } from '../lib/i18n';
import { ErrorPanel, Pill, type Tone } from '../steps';
import { LogsCard } from './logs-card';
import { NoticeBar } from './shell';

const CARD = 'rounded-xl bg-card ring-1 ring-border ring-inset';
const HEALTH_TONES: Record<Health, Tone> = { up: 'ok', starting: 'info', down: 'err', stopped: 'off' };
/** The parts in the order the design lists them: what people open first, the store last. */
const PARTS: readonly ServerPart[] = ['web', 'hub', 'postgres'];

/**
 * A part's name inside a sentence: lower-case first letter, so "Restart the data", but a name that
 * starts with the app's own name keeps it as written.
 */
function inSentence(name: string): string {
  if (name.startsWith('Gomfeed')) return name;
  return name.charAt(0).toLocaleLowerCase() + name.slice(1);
}

/** How long the server has run, in its two largest units. */
export function formatUptime(secs: number, st: Strings['server']['status']): string {
  const days = Math.floor(secs / 86_400);
  const hours = Math.floor((secs % 86_400) / 3_600);
  const minutes = Math.floor((secs % 3_600) / 60);
  if (days > 0) return `${fill(st.days, { n: days })} ${fill(st.hours, { n: hours })}`;
  if (hours > 0) return `${fill(st.hours, { n: hours })} ${fill(st.minutes, { n: minutes })}`;
  if (minutes > 0) return fill(st.minutes, { n: minutes });
  return st.underMinute;
}

/**
 * The app's own choices for the server role, read once and saved as each changes. A save that fails
 * puts the switch back and says why.
 */
export function useServerPrefs(bridge: Bridge, s: Strings, version: string, onSaved: () => void) {
  const [prefs, setPrefs] = useState<ServerPrefs | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    bridge.serverPrefs().then(
      (read) => live && setPrefs(read),
      (err: unknown) => live && toastError(s, err, version),
    );
    return () => {
      live = false;
    };
  }, [bridge, s, version]);

  const change = useCallback(
    async (patch: Partial<ServerPrefs>) => {
      if (!prefs) return;
      const next = { ...prefs, ...patch };
      setPrefs(next);
      setSaving(true);
      try {
        setPrefs(await bridge.saveServerPrefs(next));
      } catch (err) {
        setPrefs(prefs);
        toastError(s, err, version);
      } finally {
        setSaving(false);
        onSaved();
      }
    },
    [bridge, prefs, s, version, onSaved],
  );

  return { prefs, saving, change };
}

/** Asks once before an action that leaves people without Gomfeed for a while. */
export function Confirm(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  body: string;
  action: string;
  destructive?: boolean;
  onConfirm: () => void;
  /** More than the one line of `body`: points to read, a choice to make. */
  children?: ReactNode;
}) {
  const s = useStrings();
  return (
    <AlertDialog open={props.open} onOpenChange={(open) => props.onOpenChange(open)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{props.title}</AlertDialogTitle>
          <AlertDialogDescription>{props.body}</AlertDialogDescription>
        </AlertDialogHeader>
        {props.children}
        <AlertDialogFooter>
          <AlertDialogCancel>{s.server.cancel}</AlertDialogCancel>
          <AlertDialogAction
            variant={props.destructive ? 'destructive' : 'default'}
            onClick={() => {
              props.onOpenChange(false);
              props.onConfirm();
            }}
          >
            {props.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * Where the running server is reached, under the hero's headline: the address with a copy button,
 * how long it has run, the local network address with its switch, and the public address while shared.
 */
export function HeroAddresses(props: {
  state: ServerState;
  prefs: ServerPrefs | null;
  saving: boolean;
  onLan: (on: boolean) => void;
}) {
  const { state, prefs } = props;
  const s = useStrings();
  const version = useAppVersion();
  const st = s.server.status;
  const lanId = useId();
  const url = state.status.url;

  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      toast.success(st.copied);
    } catch (err) {
      toastError(s, err, version);
    }
  };

  const lanValue = !prefs?.lanAccess ? st.lanOff : (state.lanUrl ?? st.lanNoNetwork);
  return (
    <div className="mt-2.5 flex flex-col gap-1.5 text-sm text-muted-foreground">
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {url && (
          <span className="inline-flex min-w-0 items-center gap-1">
            <span className="selectable truncate font-mono text-foreground">{url}</span>
            <Button variant="ghost" size="icon-xs" aria-label={st.copyAddress} onClick={() => void copy()}>
              <CopyIcon aria-hidden />
            </Button>
          </span>
        )}
        {state.uptimeSecs !== null && (
          <span className="tabular-nums">{fill(st.uptime, { time: formatUptime(state.uptimeSecs, st) })}</span>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span>
          {st.lan}:{' '}
          <span className={cn(prefs?.lanAccess && state.lanUrl && 'selectable font-mono text-foreground')}>{lanValue}</span>
        </span>
        {prefs && (
          <span className="inline-flex items-center gap-2">
            <Switch
              size="sm"
              checked={prefs.lanAccess}
              disabled={props.saving}
              aria-labelledby={lanId}
              onCheckedChange={(on) => props.onLan(on)}
            />
            <span id={lanId} className="text-foreground">
              {st.lanSwitch}
            </span>
          </span>
        )}
      </div>
      {prefs && <p className="max-w-[64ch] text-pretty">{st.lanNote}</p>}
      {state.publicUrl && (
        <p>
          {st.public}: <span className="selectable font-mono text-foreground">{state.publicUrl}</span>
        </p>
      )}
    </div>
  );
}

/**
 * The hero's buttons: Stop, Restart and Open while the server runs, Start once it has stopped. Stop and
 * Restart ask first, since everyone loses Gomfeed meanwhile.
 */
export function HeroActions(props: { bridge: Bridge; running: boolean; onStart: () => void; onChanged: () => void }) {
  const { bridge } = props;
  const s = useStrings();
  const version = useAppVersion();
  const st = s.server.status;
  const [asking, setAsking] = useState<'stop' | 'restart' | null>(null);
  const [busy, setBusy] = useState<'stop' | 'restart' | null>(null);

  const run = async (what: 'stop' | 'restart') => {
    setBusy(what);
    try {
      if (what === 'stop') await bridge.stopServer();
      else {
        await bridge.restartServer();
        toast.success(st.restarted);
      }
    } catch (err) {
      toastError(s, err, version);
    } finally {
      setBusy(null);
      props.onChanged();
    }
  };

  if (!props.running) {
    return (
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button onClick={props.onStart}>{s.server.start}</Button>
      </div>
    );
  }
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <Button variant="outline" disabled={busy !== null} onClick={() => setAsking('stop')}>
        {busy === 'stop' ? <Spinner data-icon="inline-start" aria-hidden /> : <SquareIcon data-icon="inline-start" aria-hidden />}
        {st.stop}
      </Button>
      <Button variant="outline" disabled={busy !== null} onClick={() => setAsking('restart')}>
        {busy === 'restart' ? <Spinner data-icon="inline-start" aria-hidden /> : <RotateCwIcon data-icon="inline-start" aria-hidden />}
        {st.restart}
      </Button>
      <Button onClick={() => void bridge.openLink('hub')}>
        <ExternalLinkIcon data-icon="inline-start" aria-hidden />
        {s.server.open}
      </Button>
      <Confirm
        open={asking === 'stop'}
        onOpenChange={(open) => !open && setAsking(null)}
        title={st.stopTitle}
        body={st.stopBody}
        action={st.stop}
        destructive
        onConfirm={() => void run('stop')}
      />
      <Confirm
        open={asking === 'restart'}
        onOpenChange={(open) => !open && setAsking(null)}
        title={st.restartTitle}
        body={st.restartBody}
        action={st.restart}
        onConfirm={() => void run('restart')}
      />
    </div>
  );
}

/** The agent's word in the parts table, from its setup: running, waiting for a profile, or stopped. */
function agentPill(agent: WizardState, s: Strings): [Tone, string] {
  if (agent.running) return ['ok', s.server.health.up];
  if (!agent.profile || agent.step !== 'done') return ['warn', s.server.status.agentWaiting];
  return ['off', s.server.health.stopped];
}

/**
 * The status tab's body under the hero: the agent's notice, the parts with their port, memory and a
 * restart, the recent logs, and the storage with the two startup switches. Logs and the agent's setup
 * are read only while this tab is open, every `pollMs`.
 */
export function StatusTab(props: {
  bridge: Bridge;
  lang: Lang;
  state: ServerState;
  running: boolean;
  prefs: ServerPrefs | null;
  saving: boolean;
  onPrefs: (patch: Partial<ServerPrefs>) => void;
  pollMs: number;
  formatBytes: (bytes: number) => string;
  /** Opens this computer's agent in its own window, where it is set up and managed. */
  onAgent: () => void;
  onChanged: () => void;
}) {
  const { bridge, state, prefs } = props;
  const s = useStrings();
  const st = s.server.status;
  const version = useAppVersion();
  const id = useId();
  const [agent, setAgent] = useState<WizardState | null>(null);
  const [source, setSource] = useState<ServerPart | null>(null);
  const [asking, setAsking] = useState<ServerPart | null>(null);
  const [restarting, setRestarting] = useState<ServerPart | null>(null);
  // Both technical cards start folded; the logs are read only while theirs is open.
  const [partsOpen, setPartsOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const readLogs = useCallback((level: LogLevel, limit: number) => bridge.serverLogs(source, level, limit), [bridge, source]);

  useEffect(() => {
    let live = true;
    const read = async () => {
      try {
        const next = await bridge.wizardState(false);
        if (live) setAgent(next);
      } catch {
        // The agent's row keeps its last known state; its setup, one click away, says what is wrong.
      }
    };
    void read();
    const timer = window.setInterval(() => {
      if (!document.hidden) void read();
    }, props.pollMs);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [bridge, props.pollMs]);

  const restart = async (part: ServerPart) => {
    setRestarting(part);
    try {
      await bridge.restartService(part);
      toast.success(fill(st.restartedPart, { name: s.server.services[part] }));
    } catch (err) {
      toastError(s, err, version);
    } finally {
      setRestarting(null);
      props.onChanged();
    }
  };

  const showLogs = (part: ServerPart) => {
    setSource(part);
    setLogsOpen(true);
    // The box exists once the card has opened.
    requestAnimationFrame(() => box.current?.focus());
  };

  const use = (name: ServerPart | 'agent') => state.services.find((x) => x.name === name);
  const bytes = (n: number | null | undefined) => (n == null ? '—' : props.formatBytes(n));
  const pill = agent && agentPill(agent, s);

  // The database is what the data folder holds besides the backups kept in it.
  const backups = state.backupBytes ?? 0;
  const database = state.dataBytes === null ? null : Math.max(state.dataBytes - backups, 0);
  const whole = (state.dataBytes ?? 0) + (state.freeBytes ?? 0);
  const share = (n: number) => (whole > 0 && n > 0 ? `${Math.max((n / whole) * 100, 1)}%` : '0%');

  return (
    <>
      {agent && !agent.profile && (
        <NoticeBar title={st.agentNotice} body={st.agentNoticeBody} action={st.agentConnect} onAction={props.onAgent} />
      )}

      <Collapsible
        open={partsOpen}
        onOpenChange={setPartsOpen}
        render={<section aria-labelledby={`${id}-parts`} />}
        className={cn(CARD, 'overflow-hidden')}
      >
        <div className="flex items-start gap-3 px-4 pt-3.5 pb-3">
          <div className="min-w-0 flex-1">
            <h2 id={`${id}-parts`} className="text-h2 font-semibold tracking-tight">
              {st.partsTitle}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">{st.partsBody}</p>
          </div>
          <CollapsibleTrigger render={<Button variant="ghost" size="sm" />}>
            <ChevronDownIcon className={cn('transition-transform duration-200 ease-(--ease)', partsOpen && 'rotate-180')} aria-hidden />
            {partsOpen ? st.partsHide : st.partsShow}
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent>
        <Table className="table-fixed">
          <colgroup>
            <col />
            <col className="w-36" />
            <col className="w-24" />
            <col className="w-24" />
          </colgroup>
          <TableHeader>
            <TableRow className="border-subtle hover:bg-transparent">
              <TableHead className="pl-4 text-muted-foreground">{st.columns.part}</TableHead>
              <TableHead className="text-muted-foreground">{st.columns.state}</TableHead>
              <TableHead className="text-right text-muted-foreground">{st.columns.memory}</TableHead>
              <TableHead className="pr-4">
                <span className="sr-only">{st.columns.actions}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {PARTS.map((part) => {
              const name = s.server.services[part];
              const health = state.status[part];
              const usage = use(part);
              return (
                <TableRow key={part} className="border-subtle last:border-0">
                  <TableCell className="pl-4 whitespace-normal">
                    <p className="font-medium">{name}</p>
                    <p className="truncate text-sm text-muted-foreground">{st.subs[part]}</p>
                  </TableCell>
                  <TableCell>
                    <Pill tone={HEALTH_TONES[health]}>{s.server.health[health]}</Pill>
                  </TableCell>
                  <TableCell className="text-right text-muted-foreground tabular-nums">{bytes(usage?.memBytes)}</TableCell>
                  <TableCell className="pr-4">
                    <div className="flex justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={fill(st.restartPart, { name: inSentence(name) })}
                        disabled={!props.running || restarting !== null}
                        onClick={() => setAsking(part)}
                      >
                        {restarting === part ? <Spinner aria-hidden /> : <RotateCwIcon aria-hidden />}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={fill(st.viewLogs, { name: inSentence(name) })}
                        aria-pressed={source === part}
                        onClick={() => showLogs(part)}
                      >
                        <FileTextIcon aria-hidden />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
            <TableRow className="border-subtle last:border-0">
              <TableCell className="pl-4 whitespace-normal">
                <p className="font-medium">{s.server.services.agent}</p>
                <p className="truncate text-sm text-muted-foreground">{st.subs.agent}</p>
              </TableCell>
              <TableCell>{pill && <Pill tone={pill[0]}>{pill[1]}</Pill>}</TableCell>
              <TableCell className="text-right text-muted-foreground tabular-nums">{bytes(use('agent')?.memBytes)}</TableCell>
              <TableCell className="pr-4">
                <div className="flex justify-end">
                  <Button variant="ghost" size="icon-sm" aria-label={st.openAgent} onClick={props.onAgent}>
                    <Settings2Icon aria-hidden />
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
        </CollapsibleContent>
      </Collapsible>

      <div className="grid items-start gap-4 min-[1081px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <LogsCard
          read={readLogs}
          lang={props.lang}
          pollMs={props.pollMs}
          body={source ? fill(st.logsOnly, { name: inSentence(s.server.services[source]) }) : st.logsBody}
          open={logsOpen}
          onOpenChange={setLogsOpen}
          diagnostics={{ save: bridge.saveServerDiagnostics, reveal: bridge.revealDiagnostics }}
          boxRef={box}
          tools={
            source && (
              <Button variant="ghost" size="sm" onClick={() => setSource(null)}>
                {st.logsAllParts}
              </Button>
            )
          }
        />

        <section aria-labelledby={`${id}-storage`} className={CARD}>
          <div className="px-4 pt-3.5 pb-3">
            <h2 id={`${id}-storage`} className="text-h2 font-semibold tracking-tight">
              {st.storageTitle}
            </h2>
            {state.dataDir && (
              <p className="selectable mt-0.5 truncate font-mono text-xs text-muted-foreground" title={state.dataDir}>
                {state.dataDir}
              </p>
            )}
          </div>
          <div className="flex flex-col gap-3 px-4 pb-3.5">
            {database !== null && state.freeBytes !== null && (
              <div
                role="img"
                aria-label={fill(st.meterLabel, { data: bytes(database), backups: bytes(backups), free: bytes(state.freeBytes) })}
                className="flex h-2 overflow-hidden rounded-full bg-muted"
              >
                <span className="h-full bg-foreground" style={{ width: share(database) }} />
                <span className="h-full bg-chart-4" style={{ width: share(backups) }} />
              </div>
            )}
            <dl className="flex flex-col gap-1.5 text-sm">
              <div className="flex items-center gap-2">
                <i className="size-2 rounded-full bg-foreground" aria-hidden />
                <dt className="flex-1 text-muted-foreground">{st.legendData}</dt>
                <dd className="font-medium tabular-nums">{bytes(database)}</dd>
              </div>
              <div className="flex items-center gap-2">
                <i className="size-2 rounded-full bg-chart-4" aria-hidden />
                <dt className="flex-1 text-muted-foreground">{fill(st.legendBackups, { count: state.backupCount ?? 0 })}</dt>
                <dd className="font-medium tabular-nums">{bytes(state.backupBytes)}</dd>
              </div>
              <div className="flex items-center gap-2">
                <i className="size-2 rounded-full bg-muted ring-1 ring-border ring-inset" aria-hidden />
                <dt className="flex-1 text-muted-foreground">{st.legendFree}</dt>
                <dd className="font-medium tabular-nums">{bytes(state.freeBytes)}</dd>
              </div>
            </dl>
          </div>
          <PrefSwitch
            label={st.openAtLogin}
            body={st.openAtLoginBody}
            checked={prefs?.openAtLogin}
            disabled={!prefs || props.saving}
            onChange={(on) => props.onPrefs({ openAtLogin: on })}
          />
          <PrefSwitch
            label={st.keepRunning}
            body={st.keepRunningBody}
            checked={prefs?.keepRunning}
            disabled={!prefs || props.saving}
            onChange={(on) => props.onPrefs({ keepRunning: on })}
          />
          <UsageSwitch bridge={bridge} />
        </section>
      </div>

      <Confirm
        open={asking !== null}
        onOpenChange={(open) => !open && setAsking(null)}
        title={asking ? fill(st.restartPartTitle, { name: inSentence(s.server.services[asking]) }) : ''}
        body={
          asking === 'postgres'
            ? st.restartPostgresBody
            : asking
              ? fill(st.restartPartBody, { name: s.server.services[asking] })
              : ''
        }
        action={st.restart}
        onConfirm={() => {
          if (asking) void restart(asking);
        }}
      />
    </>
  );
}

/** A choice of the app's own, saved at once: its name and what it does at the left, its switch at the right. */
export function PrefSwitch(props: { label: string; body: string; checked: boolean | undefined; disabled: boolean; onChange: (on: boolean) => void }) {
  const id = useId();
  return (
    <div className="flex items-center gap-3 border-t border-subtle px-4 py-3">
      <div className="min-w-0 flex-1">
        <p id={id} className="font-medium">
          {props.label}
        </p>
        <p className="text-sm text-muted-foreground">{props.body}</p>
      </div>
      <Switch checked={props.checked ?? false} disabled={props.disabled} aria-labelledby={id} onCheckedChange={(on) => props.onChange(on)} />
    </div>
  );
}

/**
 * The anonymous install statistics switch, read when it shows and saved at once; a save that fails puts
 * it back and says why, with a retry. Its own command saves it, never the window's copy of the choices.
 */
export function UsageSwitch(props: { bridge: Bridge; disabled?: boolean }) {
  const { bridge } = props;
  const s = useStrings();
  const [on, setOn] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<UiError | null>(null);
  const [wanted, setWanted] = useState(true);
  const [reads, setReads] = useState(0);

  useEffect(() => {
    let live = true;
    bridge.usageStats().then(
      (read) => live && setOn(read),
      (err: unknown) => live && setError(asUiError(err)),
    );
    return () => {
      live = false;
    };
  }, [bridge, reads]);

  // A retry reads the switch again when it was never read, and saves the wanted value otherwise.
  const retry = () => {
    setError(null);
    if (on === null) setReads((n) => n + 1);
    else void change(wanted);
  };

  const change = async (next: boolean) => {
    const before = on;
    setWanted(next);
    setOn(next);
    setSaving(true);
    setError(null);
    try {
      setOn(await bridge.setUsageStats(next));
    } catch (err) {
      setOn(before);
      setError(asUiError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <PrefSwitch
        label={s.usage.label}
        body={s.usage.body}
        checked={on ?? undefined}
        disabled={on === null || saving || !!props.disabled}
        onChange={(next) => void change(next)}
      />
      {error && (
        <div className="border-t border-subtle px-4 py-3">
          <ErrorPanel error={error} disabled={saving} onAction={(action) => (action === 'retry' ? retry() : setError(null))} />
        </div>
      )}
    </>
  );
}
