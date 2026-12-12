import { ArchiveIcon, FolderOpenIcon, Trash2Icon, TriangleAlertIcon, UploadIcon } from 'lucide-react';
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
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  asUiError,
  type Backup,
  type BackupSettings,
  type Bridge,
  type ChosenBackup,
  type Lang,
  type Restored,
  type Schedule,
  type ServerData,
  type ServerTask,
  type UiError,
} from '../lib/bridge';
import { fill, type Strings, useStrings } from '../lib/i18n';
import { isWindows } from '../lib/platform';
import { ErrorPanel, Pill, type Tone } from '../steps';
import { DockerCard } from './docker-card';
import { RestoreDialog } from './restore-dialog';
import { Savebar } from './savebar';
import { TabActions, TabFoot } from './shell';
import { Confirm } from './status-tab';

/** The word typed to confirm deleting the data (`host::DELETE_WORD`). */
export const DELETE_WORD = 'gomfeed';
/** The numbers of automatic backups offered to keep. */
const KEEP_CHOICES = [3, 7, 14, 30];
const CARD = 'rounded-xl bg-card ring-1 ring-border ring-inset';
const KIND_TONES: Record<Backup['kind'], Tone> = { auto: 'off', beforeUpdate: 'info', manual: 'off' };

type Busy = null | 'now' | 'restore' | 'delete' | 'remove' | 'folder' | 'export' | 'save' | 'file';

/** When something happened or will, as people read it. */
export function formatWhen(iso: string, lang: Lang): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === 'vi' ? 'vi-VN' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

/** The schedule's choices the window changes, compared with what is saved. */
interface Draft {
  schedule: Schedule;
  keep: number;
  withConfig: boolean;
}

function changes(saved: Draft, draft: Draft): number {
  const a = saved.schedule;
  const b = draft.schedule;
  return [
    a.enabled !== b.enabled,
    a.every !== b.every,
    b.every === 'weekly' && a.weekday !== b.weekday,
    a.at !== b.at,
    saved.keep !== draft.keep,
    saved.withConfig !== draft.withConfig,
  ].filter(Boolean).length;
}

const draftOf = (s: BackupSettings): Draft => ({ schedule: s.schedule, keep: s.keep, withConfig: s.withConfig });

/** The file manager's name on this computer. */
const revealLabel = (b: Strings['server']['backup']) => (isWindows() ? b.revealWindows : b.revealMac);

/**
 * The backup tab: the last and next backup with a backup now, the backups kept with their restore, export
 * and delete, the schedule saved with the save bar, a Docker install's data moved in, and deleting the
 * server's data at the very end. A password typed for a file is sent once and never kept.
 */
export function BackupTab(props: {
  bridge: Bridge;
  lang: Lang;
  /** Changes when the server's state changes, so the tab reads its data again. */
  reload: string;
  /** The work the server is doing, none when idle. */
  task: ServerTask | null;
  /** The server is starting, stopping or busy: nothing starts. */
  working: boolean;
  /** The server runs: a backup can be taken. */
  running: boolean;
  formatBytes: (bytes: number) => string;
  onDeleted: () => void;
  /**
   * The copy taken before the last restore, while the keys did not read what it put back: kept by the
   * page, so the warning stays through tab changes until the next restore or until dismissed.
   */
  keysWarning: string | null;
  /** Each restore that went through, so the page keeps or drops the warning. */
  onRestored: (restored: Restored) => void;
  onDismissKeys: () => void;
}) {
  const { bridge, lang } = props;
  const s = useStrings();
  const b = s.server.backup;
  const id = useId();
  const [data, setData] = useState<ServerData | null>(null);
  const [settings, setSettings] = useState<BackupSettings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<UiError | null>(null);
  // The dialogs: one open at a time.
  const [bundling, setBundling] = useState<null | { export: Backup | null }>(null);
  const [restoring, setRestoring] = useState<Backup | null>(null);
  const [file, setFile] = useState<ChosenBackup | null>(null);
  const [removing, setRemoving] = useState<Backup | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [word, setWord] = useState('');
  // The draft follows what is saved until the person changes it.
  const edited = useRef(false);

  const load = useCallback(async () => {
    try {
      const [nextData, nextSettings] = await Promise.all([bridge.serverData(), bridge.backupSettings()]);
      setData(nextData);
      setSettings(nextSettings);
      if (!edited.current) setDraft(draftOf(nextSettings));
    } catch (err) {
      setError(asUiError(err));
    }
  }, [bridge]);

  useEffect(() => {
    void load();
  }, [load, props.reload]);

  const run = async (what: Busy, f: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await f();
    } catch (err) {
      setError(asUiError(err));
    }
    setBusy(null);
    await load();
  };

  // A restore that fails changes nothing, so the warning of the one before stays true.
  const restoreWith = (start: () => Promise<Restored>, done: string) =>
    void run('restore', async () => {
      const restored = await start();
      props.onRestored(restored);
      if (restored.keys !== 'unreadable') toast.success(done);
    });

  const chooseFile = () =>
    void run('file', async () => {
      const chosen = await bridge.chooseBackupFile();
      if (chosen) setFile(chosen);
    });

  const save = () =>
    void run('save', async () => {
      if (!draft) return;
      await bridge.saveBackupSettings(draft.schedule, draft.keep, draft.withConfig);
      edited.current = false;
    });
  const discard = () => {
    edited.current = false;
    if (settings) setDraft(draftOf(settings));
  };
  const change = (patch: Partial<Draft> | ((d: Draft) => Draft)) => {
    edited.current = true;
    setDraft((d) => (d ? (typeof patch === 'function' ? patch(d) : { ...d, ...patch }) : d));
  };
  const schedule = (patch: Partial<Schedule>) => change((d) => ({ ...d, schedule: { ...d.schedule, ...patch } }));

  const working = props.working || busy !== null;

  if (!data || !settings || !draft)
    return error ? <ErrorPanel error={error} disabled={false} onAction={() => void load()} /> : null;

  const failure = error ?? data.backupError ?? data.failure;
  const newest = data.backups[0] ?? null;
  const total = data.backups.reduce((sum, x) => sum + x.bytes, 0);
  const count = changes(draftOf(settings), draft);
  const keepChoices = [...new Set([...KEEP_CHOICES.filter((n) => n <= settings.keepMax), draft.keep])].sort((x, y) => x - y);
  const reveal = revealLabel(b);
  const backingUp = props.task === 'backup' || busy === 'now';

  return (
    <>
      <TabActions>
        <Button variant="outline" disabled={working} onClick={chooseFile}>
          <UploadIcon data-icon="inline-start" aria-hidden />
          {b.fromFile}
        </Button>
      </TabActions>

      {failure && (
        <ErrorPanel
          error={failure}
          disabled={working}
          onAction={() => setError(null)}
        />
      )}

      {props.keysWarning !== null && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-warn-bg px-4 py-3 text-sm">
          <TriangleAlertIcon className="size-4 shrink-0 text-warn" aria-hidden />
          <p className="min-w-0 flex-1">{fill(b.keysUnreadable, { before: props.keysWarning })}</p>
          <Button variant="ghost" size="sm" onClick={props.onDismissKeys}>
            {b.keysDismiss}
          </Button>
        </div>
      )}

      <section aria-label={b.listTitle} className={`${CARD} flex flex-col`}>
        <div className="grid gap-4 px-4 py-3.5 sm:grid-cols-3">
          <Stat label={b.last}>
            <span className="tabular-nums">{newest ? formatWhen(newest.at, lang) : b.lastNone}</span>
            {(newest || data.backupError) && <Pill tone={data.backupError ? 'err' : 'ok'}>{data.backupError ? b.failed : b.ok}</Pill>}
          </Stat>
          <Stat label={b.next}>
            <span className="tabular-nums">{settings.nextAt ? formatWhen(settings.nextAt, lang) : b.nextOff}</span>
            {settings.nextAt && (
              <span className="text-sm text-muted-foreground">{settings.schedule.every === 'weekly' ? b.everyWeekly : b.everyDaily}</span>
            )}
          </Stat>
          <Stat label={b.kept}>
            <span className="tabular-nums">{fill(b.keptValue, { count: data.backups.length, size: props.formatBytes(total) })}</span>
            <span>
              <Button disabled={working || !props.running || data.lowDisk} onClick={() => setBundling({ export: null })}>
                {backingUp ? <Spinner data-icon="inline-start" aria-hidden /> : <ArchiveIcon data-icon="inline-start" aria-hidden />}
                {b.now}
              </Button>
            </span>
          </Stat>
        </div>
        {backingUp && (
          <p aria-live="polite" className="flex items-center gap-2 border-t border-subtle px-4 py-3 text-sm text-muted-foreground">
            <Spinner aria-hidden />
            {s.server.tasks.backup}
          </p>
        )}
        {data.lowDisk && <p className="border-t border-subtle px-4 py-3 text-sm text-warn">{s.server.lowDisk}</p>}
      </section>

      <section aria-labelledby={`${id}-list`} className={CARD}>
        <div className="px-4 pt-3.5 pb-3">
          <h2 id={`${id}-list`} className="text-h2 font-semibold tracking-tight">
            {b.listTitle}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{b.listBody}</p>
        </div>
        {data.backups.length === 0 ? (
          <p className="border-t border-subtle px-4 py-3.5 text-sm text-muted-foreground">{b.empty}</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr className="border-t border-subtle">
                <th className="py-2 pl-4 font-medium">{b.colWhen}</th>
                <th className="py-2 font-medium max-md:hidden">{b.colKind}</th>
                <th className="py-2 text-right font-medium">{b.colSize}</th>
                <th className="py-2 pl-4 font-medium max-md:hidden">{b.colVersion}</th>
                <th className="py-2 pr-4">
                  <span className="sr-only">{b.restore}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.backups.map((x) => {
                const when = formatWhen(x.at, lang);
                return (
                  <tr key={x.name} className="border-t border-subtle">
                    <td className="py-2 pl-4">
                      <span className="flex flex-wrap items-center gap-x-2">
                        <span className="tabular-nums">{when}</span>
                        {x.encrypted && <Pill tone="info">{b.encrypted}</Pill>}
                      </span>
                      {x.place === 'folder' && <span className="text-xs text-muted-foreground">{b.inFolder}</span>}
                    </td>
                    <td className="py-2 max-md:hidden">
                      <Pill tone={KIND_TONES[x.kind]} dot={false}>
                        {b.kinds[x.kind]}
                      </Pill>
                    </td>
                    <td className="py-2 text-right text-muted-foreground tabular-nums">{props.formatBytes(x.bytes)}</td>
                    <td className="py-2 pl-4 font-mono text-xs text-muted-foreground tabular-nums max-md:hidden">{x.serverVersion ?? '—'}</td>
                    <td className="py-2 pr-4">
                      <span className="flex items-center justify-end gap-1">
                        <Button variant="outline" size="sm" disabled={working} aria-label={`${b.restore} ${when}`} onClick={() => setRestoring(x)}>
                          {b.restore}
                        </Button>
                        <Button variant="ghost" size="sm" disabled={working} aria-label={`${b.export} ${when}`} onClick={() => setBundling({ export: x })}>
                          {b.export}
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`${reveal} ${when}`}
                          onClick={() => void bridge.revealBackup(x.name).catch((err: unknown) => setError(asUiError(err)))}
                        >
                          <FolderOpenIcon aria-hidden />
                        </Button>
                        <Button variant="ghost" size="icon-sm" disabled={working} aria-label={`${b.remove} ${when}`} onClick={() => setRemoving(x)}>
                          <Trash2Icon aria-hidden />
                        </Button>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <div className="grid items-start gap-4 min-[1081px]:grid-cols-2">
        <section aria-labelledby={`${id}-auto`} className={CARD}>
          <div className="flex items-center gap-3 px-4 pt-3.5 pb-3">
            <h2 id={`${id}-auto`} className="min-w-0 flex-1 text-h2 font-semibold tracking-tight">
              {b.autoTitle}
            </h2>
            <Switch
              aria-label={b.autoSwitch}
              checked={draft.schedule.enabled}
              disabled={working}
              onCheckedChange={(on) => schedule({ enabled: on })}
            />
          </div>
          <Row label={b.often} labelId={`${id}-often`}>
            <ToggleGroup
              aria-labelledby={`${id}-often`}
              size="sm"
              variant="outline"
              spacing={0}
              disabled={working || !draft.schedule.enabled}
              value={[draft.schedule.every]}
              onValueChange={(value: unknown[]) => {
                const next = value[0];
                if (next === 'daily' || next === 'weekly') schedule({ every: next });
              }}
            >
              <ToggleGroupItem value="daily">{b.daily}</ToggleGroupItem>
              <ToggleGroupItem value="weekly">{b.weekly}</ToggleGroupItem>
            </ToggleGroup>
            <Input
              type="time"
              aria-label={b.at}
              className="w-28 font-mono tabular-nums"
              disabled={working || !draft.schedule.enabled}
              value={draft.schedule.at}
              onChange={(e) => schedule({ at: e.target.value })}
            />
          </Row>
          {draft.schedule.every === 'weekly' && (
            <Row label={b.weekday} labelId={`${id}-weekday`}>
              <ToggleGroup
                aria-labelledby={`${id}-weekday`}
                size="sm"
                variant="outline"
                spacing={0}
                disabled={working || !draft.schedule.enabled}
                value={[String(draft.schedule.weekday)]}
                onValueChange={(value: unknown[]) => {
                  const next = Number(value[0]);
                  if (next >= 1 && next <= 7) schedule({ weekday: next });
                }}
              >
                {b.weekdays.map((day, i) => (
                  <ToggleGroupItem key={day} value={String(i + 1)}>
                    {day}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Row>
          )}
          <Row label={b.keep} labelId={`${id}-keep`} help={b.keepHelp}>
            <Select
              items={Object.fromEntries(keepChoices.map((n) => [String(n), fill(b.keepValue, { count: n })]))}
              value={String(draft.keep)}
              disabled={working}
              onValueChange={(value) => change({ keep: Number(value) })}
            >
              <SelectTrigger aria-labelledby={`${id}-keep`} className="min-w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {keepChoices.map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {fill(b.keepValue, { count: n })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Row>
          <Row label={b.folder} labelId={`${id}-folder`} help={b.folderHelp}>
            <span className="selectable min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={settings.folder ?? undefined}>
              {settings.folder ?? b.folderNone}
            </span>
            {settings.folder && (
              <Button
                variant="ghost"
                size="sm"
                aria-describedby={`${id}-folder`}
                disabled={working}
                onClick={() => void run('folder', () => bridge.clearBackupFolder())}
              >
                {b.clearFolder}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              aria-describedby={`${id}-folder`}
              disabled={working}
              onClick={() =>
                void run('folder', async () => {
                  await bridge.chooseBackupFolder();
                })
              }
            >
              {busy === 'folder' && <Spinner aria-hidden />}
              {settings.folder ? b.change : b.choose}
            </Button>
          </Row>
          <div className="flex flex-col gap-2.5 border-t border-subtle px-4 py-3.5">
            <p className="text-sm font-medium">{b.contents}</p>
            <Check id={`${id}-db`} label={b.database} note={b.databaseNote} checked disabled />
            <Check
              id={`${id}-config`}
              label={b.withConfig}
              note={settings.folder ? b.withConfigNote : b.needsFolder}
              checked={draft.withConfig}
              disabled={working || !settings.folder}
              onChange={(on) => change({ withConfig: on })}
            />
            {draft.withConfig && <p className="text-sm text-warn">{b.withConfigWarn}</p>}
          </div>
        </section>

        <DockerCard bridge={bridge} working={working} onImport={(start) => restoreWith(start, b.dockerDone)} />
      </div>

      <section aria-labelledby={`${id}-delete`} className={`${CARD} flex flex-col gap-3 px-4 py-3.5 ring-err/40`}>
        <p className="text-xs font-medium tracking-wide text-err uppercase">{b.danger}</p>
        <div className="flex items-center gap-4">
          <div className="min-w-0 flex-1">
            <h2 id={`${id}-delete`} className="text-h2 font-semibold tracking-tight">
              {b.deleteTitle}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">{b.deleteBody}</p>
          </div>
          {!deleting && (
            <Button variant="destructive" disabled={working} onClick={() => setDeleting(true)}>
              {b.deleteButton}
            </Button>
          )}
        </div>
        {deleting && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-word`} className="text-sm font-medium">
              {fill(b.deleteConfirm, { word: DELETE_WORD })}
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={`${id}-word`}
                className="max-w-56"
                autoComplete="off"
                spellCheck={false}
                value={word}
                onChange={(e) => setWord(e.target.value)}
              />
              <Button
                variant="destructive"
                disabled={working || word.trim().toLowerCase() !== DELETE_WORD}
                onClick={() =>
                  void run('delete', async () => {
                    await bridge.deleteServerData(word);
                    props.onDeleted();
                  })
                }
              >
                {busy === 'delete' && <Spinner aria-hidden />}
                {b.deleteForever}
              </Button>
              <Button
                variant="ghost"
                disabled={busy === 'delete'}
                onClick={() => {
                  setDeleting(false);
                  setWord('');
                }}
              >
                {s.server.cancel}
              </Button>
            </div>
          </div>
        )}
      </section>

      <TabFoot>
        <Savebar count={count} restarts={false} busy={busy === 'save'} onDiscard={discard} onSave={save} />
      </TabFoot>

      <BundleDialog
        open={bundling !== null}
        onOpenChange={(open) => !open && setBundling(null)}
        title={bundling?.export ? fill(b.exportTitle, { at: formatWhen(bundling.export.at, lang) }) : b.now}
        body={bundling?.export ? b.exportBody : b.nowBody}
        note={bundling?.export ? null : settings.folder ? fill(b.copyNote, { folder: settings.folder }) : b.noFolderNote}
        options={bundling?.export != null || settings.folder !== null}
        action={bundling?.export ? b.exportStart : b.start}
        onConfirm={(withConfig, password) => {
          const target = bundling?.export ?? null;
          setBundling(null);
          if (target)
            void run('export', async () => {
              if (await bridge.exportBackup(target.name, withConfig, password)) toast.success(b.exported);
            });
          else
            void run('now', async () => {
              await bridge.backUpNow(withConfig, password);
              toast.success(b.done);
            });
        }}
      />

      <RestoreDialog
        open={restoring !== null}
        onOpenChange={(open) => !open && setRestoring(null)}
        what={restoring ? fill(b.restoreWhat, { at: formatWhen(restoring.at, lang) }) : ''}
        encrypted={restoring?.encrypted ?? false}
        onConfirm={(password) => {
          const target = restoring;
          if (target) restoreWith(() => bridge.restoreBackup(target.name, password), b.restored);
        }}
      />

      <RestoreDialog
        open={file !== null}
        onOpenChange={(open) => !open && setFile(null)}
        what={file?.name ?? ''}
        encrypted={file?.encrypted ?? false}
        details={file && <FileDetails file={file} lang={lang} />}
        onConfirm={(password) => restoreWith(() => bridge.restoreFromFile(password), b.restored)}
      />

      <Confirm
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={removing ? fill(b.removeTitle, { at: formatWhen(removing.at, lang) }) : ''}
        body={b.removeBody}
        action={b.removeConfirm}
        destructive
        onConfirm={() => {
          const target = removing;
          if (target) void run('remove', () => bridge.deleteBackup(target.name));
        }}
      />
    </>
  );
}

function Stat(props: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <span className="text-xs text-muted-foreground">{props.label}</span>
      {props.children}
    </div>
  );
}

/** One choice of the schedule card: its name at the left, its controls at the right. */
function Row(props: { label: string; labelId: string; help?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-subtle px-4 py-3">
      <div className="min-w-40 flex-1">
        <p id={props.labelId} className="text-sm font-medium">
          {props.label}
        </p>
        {props.help && <p className="text-sm text-muted-foreground">{props.help}</p>}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">{props.children}</div>
    </div>
  );
}

function Check(props: { id: string; label: string; note: string; checked: boolean; disabled: boolean; onChange?: (on: boolean) => void }) {
  return (
    <div className="flex items-start gap-2.5 text-sm">
      <Checkbox
        className="mt-0.5"
        checked={props.checked}
        disabled={props.disabled}
        aria-labelledby={`${props.id}-label`}
        aria-describedby={`${props.id}-note`}
        onCheckedChange={(on) => props.onChange?.(on === true)}
      />
      <span className="flex flex-col">
        <span id={`${props.id}-label`} className="font-medium">
          {props.label}
        </span>
        <span id={`${props.id}-note`} className="text-muted-foreground">
          {props.note}
        </span>
      </span>
    </div>
  );
}

/** What a chosen file says about itself, before it replaces the data. */
function FileDetails({ file, lang }: { file: ChosenBackup; lang: Lang }) {
  const b = useStrings().server.backup;
  if (file.encrypted) return null;
  if (!file.manifest) return <p>{b.fileDump}</p>;
  return (
    <>
      <p className="tabular-nums">{fill(b.fileMade, { at: formatWhen(file.manifest.createdAt, lang), version: file.manifest.serverVersion })}</p>
      {file.manifest.withConfig && <p>{b.fileConfig}</p>}
    </>
  );
}

/**
 * Asks how a backup's file is written: with the configuration or not, and with a password typed twice or
 * none. The password leaves the dialog with the confirm and is not kept.
 */
function BundleDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  body: string;
  note: string | null;
  /** The file can hold the configuration and have a password. */
  options: boolean;
  action: string;
  onConfirm: (withConfig: boolean, password: string | null) => void;
}) {
  const s = useStrings();
  const b = s.server.backup;
  const id = useId();
  const [withConfig, setWithConfig] = useState(false);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');

  const reset = () => {
    setWithConfig(false);
    setPassword('');
    setAgain('');
  };
  const mismatch = password !== again;
  const confirm = () => {
    const sent = props.options && password ? password : null;
    const config = props.options && withConfig;
    reset();
    props.onConfirm(config, sent);
  };

  return (
    <AlertDialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) reset();
        props.onOpenChange(open);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{props.title}</AlertDialogTitle>
          <AlertDialogDescription>{props.body}</AlertDialogDescription>
        </AlertDialogHeader>
        {props.note && <p className="text-sm text-muted-foreground">{props.note}</p>}
        {props.options && (
          <div className="flex flex-col gap-3">
            <Check id={`${id}-config`} label={b.withConfig} note={b.withConfigNote} checked={withConfig} disabled={false} onChange={setWithConfig} />
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-password`} className="text-sm font-medium">
                {b.password}
              </label>
              <Input
                id={`${id}-password`}
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            {password && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${id}-again`} className="text-sm font-medium">
                  {b.passwordAgain}
                </label>
                <Input
                  id={`${id}-again`}
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  aria-invalid={again !== '' && mismatch}
                  value={again}
                  onChange={(e) => setAgain(e.target.value)}
                />
                {again !== '' && mismatch && <p className="text-sm text-err">{b.passwordMismatch}</p>}
                <p className="text-sm text-muted-foreground">{b.passwordNote}</p>
              </div>
            )}
            {withConfig && !password && <p className="text-sm text-warn">{b.configNoPassword}</p>}
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{s.server.cancel}</AlertDialogCancel>
          <AlertDialogAction disabled={props.options && password !== '' && mismatch} onClick={confirm}>
            {props.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

