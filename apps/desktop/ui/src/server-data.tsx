import { useCallback, useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { asUiError, type Backup, type Bridge, type Lang, type ServerData, type UiError } from './lib/bridge';
import { fill, STRINGS } from './lib/i18n';
import { Buttons, ErrorPanel } from './steps';

/** Days the app keeps backups (`backup::KEEP_DAYS`). */
export const KEEP_DAYS = 14;
/** The word typed to confirm deleting the data (`host::DELETE_WORD`). */
export const DELETE_WORD = 'gomfeed';

type Busy = null | 'check' | 'folder' | 'restore' | 'delete';
type Note = null | { kind: 'upToDate' } | { kind: 'updated'; version: string };

const CARD = 'rounded-xl bg-card ring-1 ring-border ring-inset';

/** When a backup was taken, as people read it. */
export function formatWhen(iso: string, lang: Lang): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === 'vi' ? 'vi-VN' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

/**
 * The server's version and updates (`part` "version"), or its backups and where they are copied, a
 * restore, and deleting the data (`part` "backups"). `reload` changes when the server's state changes,
 * so this reads its data again.
 */
export function ServerDataSection(props: {
  bridge: Bridge;
  lang: Lang;
  part: 'version' | 'backups';
  reload: string;
  formatBytes: (bytes: number) => string;
  onDeleted: () => void;
}) {
  const { bridge, lang } = props;
  const s = STRINGS[lang].server;
  const id = useId();
  const [data, setData] = useState<ServerData | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [restoring, setRestoring] = useState<Backup | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [word, setWord] = useState('');

  const load = useCallback(async () => {
    try {
      setData(await bridge.serverData());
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
    setNote(null);
    try {
      await f();
    } catch (err) {
      setError(asUiError(err));
    }
    setBusy(null);
    await load();
  };

  const check = () =>
    run('check', async () => {
      const out = await bridge.checkServerUpdate();
      setNote(out.outcome === 'updated' ? { kind: 'updated', version: out.version } : { kind: 'upToDate' });
    });

  const restore = (backup: Backup) =>
    run('restore', async () => {
      setRestoring(null);
      await bridge.restoreBackup(backup.name);
    });

  const remove = () =>
    run('delete', async () => {
      await bridge.deleteServerData(word);
      props.onDeleted();
    });

  if (!data) return null;
  // The failure of the last update or restore, unless one this window started says it already.
  const failure = error ?? (props.part === 'version' ? data.failure : (data.backupError ?? data.failure));
  const deleteLabel = fill(s.deleteConfirm, { word: DELETE_WORD });
  const failurePanel = failure && (
    <ErrorPanel
      error={failure}
      disabled={busy !== null}
      onAction={(action) => (action === 'openLogs' ? void bridge.openLink('logs') : setError(null))}
    />
  );

  if (props.part === 'version') {
    return (
      <>
      <section aria-labelledby={`${id}-version`} className={`${CARD} flex flex-col gap-2 px-4 py-3.5`}>
        <div className="flex items-center gap-4">
          <div className="min-w-0 flex-1">
            <h2 id={`${id}-version`} className="text-h2 font-semibold tracking-tight">
              {s.version}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground tabular-nums">{data.version ?? data.builtFor}</p>
          </div>
          <Button variant="outline" disabled={busy !== null} onClick={() => void check()}>
            {busy === 'check' && <Spinner aria-hidden />}
            {s.checkUpdate}
          </Button>
        </div>
        <div aria-live="polite" className="text-sm text-muted-foreground empty:hidden">
          {note?.kind === 'upToDate' && s.upToDate}
          {note?.kind === 'updated' && fill(s.updated, { version: note.version })}
          {!note && data.appTooOld && fill(s.appTooOld, { version: data.appTooOld })}
        </div>
        {data.lowDisk && <p className="text-sm text-warn">{s.lowDisk}</p>}
      </section>
      {failurePanel}
      </>
    );
  }

  return (
    <>
      {failurePanel}

      <section aria-labelledby={`${id}-backups`} className={CARD}>
        <div className="px-4 pt-3.5 pb-2">
          <h2 id={`${id}-backups`} className="text-h2 font-semibold tracking-tight">
            {s.backupsTitle}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{fill(s.backupsBody, { days: KEEP_DAYS })}</p>
        </div>
        {data.backups.length === 0 ? (
          <p className="px-4 pb-3.5 text-sm text-muted-foreground">{s.noBackups}</p>
        ) : (
          <ul className="border-t border-subtle [&>li+li]:border-t [&>li+li]:border-subtle">
            {data.backups.map((b) => (
              <li key={b.name} className="flex min-h-11 flex-col justify-center gap-2 px-4 py-1.5">
                <div className="flex items-center gap-3">
                  <span className="min-w-0 flex-1 truncate tabular-nums">
                    {formatWhen(b.at, lang)}
                    {b.place === 'folder' && <span className="text-muted-foreground"> · {s.inFolder}</span>}
                  </span>
                  <span className="text-sm text-muted-foreground tabular-nums">{props.formatBytes(b.bytes)}</span>
                  <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => setRestoring(b)}>
                    {s.restore}
                  </Button>
                </div>
                {restoring?.name === b.name && (
                  <div role="alertdialog" aria-labelledby={`${id}-restore`} className="flex flex-col gap-2 rounded-lg bg-warn-bg p-3">
                    <p id={`${id}-restore`} className="font-medium">
                      {fill(s.restoreTitle, { at: formatWhen(b.at, lang) })}
                    </p>
                    <p className="text-sm">{s.restoreBody}</p>
                    <Buttons>
                      <Button disabled={busy !== null} onClick={() => void restore(b)}>
                        {s.restore}
                      </Button>
                      <Button variant="ghost" onClick={() => setRestoring(null)}>
                        {s.cancel}
                      </Button>
                    </Buttons>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="flex min-h-11 items-center gap-3 border-t border-subtle px-4 py-1.5">
          <span className="font-medium">{s.folder}</span>
          <span className="selectable min-w-0 flex-1 truncate text-sm text-muted-foreground" title={data.backupFolder ?? undefined}>
            {data.backupFolder ?? s.folderNone}
          </span>
          {data.backupFolder && (
            <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void run('folder', () => bridge.clearBackupFolder())}>
              {s.clearFolder}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={busy !== null}
            onClick={() =>
              void run('folder', async () => {
                await bridge.chooseBackupFolder();
              })
            }
          >
            {busy === 'folder' && <Spinner aria-hidden />}
            {s.chooseFolder}
          </Button>
        </div>
      </section>

      <section aria-labelledby={`${id}-delete`} className={`${CARD} flex flex-col gap-3 px-4 py-3.5`}>
        <div className="flex items-center gap-4">
          <div className="min-w-0 flex-1">
            <h2 id={`${id}-delete`} className="text-h2 font-semibold tracking-tight">
              {s.deleteTitle}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">{s.deleteBody}</p>
          </div>
          {!deleting && (
            <Button variant="destructive" disabled={busy !== null} onClick={() => setDeleting(true)}>
              {s.deleteButton}
            </Button>
          )}
        </div>
        {deleting && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-word`} className="text-sm font-medium">
              {deleteLabel}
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
              <Button variant="destructive" disabled={busy !== null || word.trim().toLowerCase() !== DELETE_WORD} onClick={() => void remove()}>
                {busy === 'delete' && <Spinner aria-hidden />}
                {s.deleteForever}
              </Button>
              <Button
                variant="ghost"
                disabled={busy === 'delete'}
                onClick={() => {
                  setDeleting(false);
                  setWord('');
                }}
              >
                {s.cancel}
              </Button>
            </div>
          </div>
        )}
      </section>
    </>
  );
}
