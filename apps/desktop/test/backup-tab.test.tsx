import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import en from '../ui/i18n/en.json';
import type { Backup, BackupSettings, Bridge, ChosenBackup, DockerChoice, ServerData, UiError } from '../ui/src/lib/bridge';
import { fill, StringsContext } from '../ui/src/lib/i18n';
import { BackupTab, formatWhen } from '../ui/src/control/backup-tab';
import { ControlShell, PageHead } from '../ui/src/control/shell';

// A toast left showing when a test ends would be shown again by the next test's window.
afterEach(() => {
  cleanup();
  toast.dismiss();
});

const B = en.server.backup;
const NEWEST: Backup = {
  name: 'hub-2026-12-08T02-00-00-000Z.dump',
  at: '2026-12-08T02:00:00.000Z',
  bytes: 12_000_000,
  place: 'data',
  kind: 'auto',
  serverVersion: '0.2.0',
  encrypted: false,
};
const LOCKED: Backup = {
  name: 'gomfeed-2026-11-20T02-00-00-000Z.gfbackup',
  at: '2026-11-20T02:00:00.000Z',
  bytes: 9_000_000,
  place: 'folder',
  kind: 'manual',
  serverVersion: '0.1.9',
  encrypted: true,
};
const DATA: ServerData = {
  version: '0.2.0',
  builtFor: '0.2.0',
  backups: [NEWEST, LOCKED],
  backupFolder: null,
  appTooOld: null,
  failure: null,
  backupError: null,
  lowDisk: false,
};
const SETTINGS: BackupSettings = {
  folder: null,
  schedule: { enabled: true, every: 'daily', weekday: 1, at: '02:00' },
  keep: 7,
  keepMax: 30,
  withConfig: false,
  nextAt: '2026-12-11T02:00:00.000Z',
};
const NO_DOCKER: DockerChoice = { dump: null, env: null, keyFile: null, keyFileNamed: null, settings: [], problem: null, ready: false };
const SECRET = 'correct horse battery staple';

/** The calls the backup tab makes; the window's other calls stay out of these tests. */
function fakeBridge(over: Partial<Bridge> = {}) {
  return {
    serverData: vi.fn(async () => DATA),
    backupSettings: vi.fn(async () => SETTINGS),
    saveBackupSettings: vi.fn(async () => {}),
    backUpNow: vi.fn(async () => 'hub-new.dump'),
    deleteBackup: vi.fn(async () => {}),
    restoreBackup: vi.fn(async () => ({ keys: 'readable' as const, before: 'hub-before.dump' })),
    chooseBackupFile: vi.fn(async (): Promise<ChosenBackup | null> => null),
    restoreFromFile: vi.fn(async () => ({ keys: 'readable' as const, before: 'hub-before.dump' })),
    exportBackup: vi.fn(async () => '/Volumes/USB/backup.gfbackup'),
    revealBackup: vi.fn(async () => {}),
    chooseBackupFolder: vi.fn(async () => null),
    clearBackupFolder: vi.fn(async () => {}),
    deleteServerData: vi.fn(async () => {}),
    dockerChoice: vi.fn(async () => NO_DOCKER),
    chooseDockerFile: vi.fn(async () => NO_DOCKER),
    importDocker: vi.fn(async () => ({ keys: 'readable' as const, before: 'hub-before.dump' })),
    openLink: vi.fn(async () => true),
    ...over,
    // The tab reaches only the calls above; a full bridge would add nothing to what these tests check.
  } as unknown as Bridge;
}

/**
 * The tab with the restore warning kept outside it, as the server page keeps it. Its "Remount" button
 * builds the tab again, as a move to another tab and back does.
 */
function Harness(props: { bridge: Bridge; running?: boolean; task?: 'backup' | null; onDeleted?: () => void }) {
  const [keysWarning, setKeysWarning] = useState<string | null>(null);
  const [mount, setMount] = useState(0);
  return (
    <>
      <button type="button" onClick={() => setMount((n) => n + 1)}>
        Remount
      </button>
      <BackupTab
        key={mount}
        bridge={props.bridge}
        lang="en"
        reload=""
        task={props.task ?? null}
        working={props.task != null}
        running={props.running ?? true}
        formatBytes={(b) => `${Math.round(b / 1e6)} MB`}
        onDeleted={props.onDeleted ?? (() => {})}
        keysWarning={keysWarning}
        onRestored={(r) => setKeysWarning(r.keys === 'unreadable' ? r.before : null)}
        onDismissKeys={() => setKeysWarning(null)}
      />
    </>
  );
}

/** The tab in the window's frame, so its head action and save bar have their places. */
function renderTab(bridge: Bridge, props: { running?: boolean; task?: 'backup' | null; onDeleted?: () => void } = {}) {
  return render(
    <StringsContext.Provider value={en}>
      <ControlShell
        tab="backup"
        onTab={() => {}}
        status={null}
        badges={{}}
        version="0.2.0"
        language="system"
        onLanguage={async () => {}}
        data={null}
        head={<PageHead title={en.control.nav.backup} body="" />}
      >
        <Harness bridge={bridge} {...props} />
      </ControlShell>
    </StringsContext.Provider>,
  );
}

const when = (backup: Backup) => formatWhen(backup.at, 'en');
/** The words of the toasts on screen. */
const toasts = () => [...document.querySelectorAll('[data-sonner-toast]')].map((t) => t.textContent ?? '').join('\n');

/** Restores the newest backup, confirming in the dialog. */
async function restoreNewest() {
  fireEvent.click(await screen.findByRole('button', { name: `${B.restore} ${when(NEWEST)}` }));
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: B.restore }));
}

describe('the backup tab', () => {
  it('lists the backups with their kind, version and the ones needing a password', async () => {
    renderTab(fakeBridge());
    const rows = await screen.findAllByRole('row');
    // A head row, then the backups newest first.
    expect(rows).toHaveLength(3);
    expect(within(rows[1]!).getByText(B.kinds.auto)).toBeTruthy();
    expect(within(rows[1]!).getByText('0.2.0')).toBeTruthy();
    expect(within(rows[1]!).queryByText(B.encrypted)).toBeNull();
    expect(within(rows[2]!).getByText(B.kinds.manual)).toBeTruthy();
    expect(within(rows[2]!).getByText(B.encrypted)).toBeTruthy();
    expect(within(rows[2]!).getByText(B.inFolder)).toBeTruthy();
    expect(screen.getByText(fill(B.keptValue, { count: 2, size: '21 MB' }))).toBeTruthy();
  });

  it('restores a backup only once asked again, then says it is done', async () => {
    const bridge = fakeBridge();
    renderTab(bridge);
    fireEvent.click(await screen.findByRole('button', { name: `${B.restore} ${when(NEWEST)}` }));
    expect(bridge.restoreBackup).not.toHaveBeenCalled();
    const ask = screen.getByRole('alertdialog');
    expect(ask.textContent).toContain(fill(B.restoreTitle, { what: fill(B.restoreWhat, { at: when(NEWEST) }) }));
    expect(within(ask).queryByLabelText(B.restorePassword)).toBeNull();
    fireEvent.click(within(ask).getByRole('button', { name: B.restore }));
    await waitFor(() => expect(bridge.restoreBackup).toHaveBeenCalledWith(NEWEST.name, null));
    expect(await screen.findByText(B.restored)).toBeTruthy();
  });

  it('asks for the password of a backup that has one and sends it once', async () => {
    const bridge = fakeBridge({
      restoreBackup: vi.fn(async () => ({ keys: 'unreadable' as const, before: 'hub-before.dump' })),
    });
    renderTab(bridge);
    fireEvent.click(await screen.findByRole('button', { name: `${B.restore} ${when(LOCKED)}` }));
    const ask = screen.getByRole('alertdialog');
    const go = within(ask).getByRole('button', { name: B.restore });
    expect(go.hasAttribute('disabled')).toBe(true);
    fireEvent.change(within(ask).getByLabelText(B.restorePassword), { target: { value: SECRET } });
    fireEvent.click(go);
    await waitFor(() => expect(bridge.restoreBackup).toHaveBeenCalledWith(LOCKED.name, SECRET));
    // The keys do not read the restored secrets: the one thing left to fix, said on the tab, not in a toast.
    const warning = fill(B.keysUnreadable, { before: 'hub-before.dump' });
    expect((await screen.findByRole('alert')).textContent).toContain(warning);
    expect(toasts()).not.toContain(warning);
    expect(toasts()).not.toContain(B.restored);
    // Nothing on the page holds the password once sent.
    expect(document.body.innerHTML).not.toContain(SECRET);
  });

  it('keeps the keys warning on the tab until a restore whose keys read, and never brings it back', async () => {
    const restoreBackup = vi
      .fn()
      .mockResolvedValueOnce({ keys: 'unreadable', before: 'hub-before.dump' })
      .mockResolvedValueOnce({ keys: 'readable', before: 'hub-before-2.dump' });
    renderTab(fakeBridge({ restoreBackup }));
    await restoreNewest();
    const warning = fill(B.keysUnreadable, { before: 'hub-before.dump' });
    expect((await screen.findByRole('alert')).textContent).toContain(warning);
    // The tab built again, as after a move to another tab and back, still says it.
    fireEvent.click(screen.getByRole('button', { name: 'Remount' }));
    expect((await screen.findByRole('alert')).textContent).toContain(warning);
    await restoreNewest();
    await waitFor(() => expect(restoreBackup).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(B.restored)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    // Once the toast is gone, the old warning does not come back.
    await waitFor(() => expect(screen.queryByText(B.restored)).toBeNull(), { timeout: 5000 });
    expect(screen.queryByText(warning)).toBeNull();
  }, 10_000);

  it('keeps the keys warning through a failed restore, and hides it when dismissed', async () => {
    const wrong: UiError = { code: 'BACKUP_PASSWORD', key: 'serverBackupPassword', action: 'retry', detail: '' };
    const restoreBackup = vi
      .fn()
      .mockResolvedValueOnce({ keys: 'unreadable', before: 'hub-before.dump' })
      .mockRejectedValueOnce(wrong);
    renderTab(fakeBridge({ restoreBackup }));
    await restoreNewest();
    const alert = await screen.findByRole('alert');
    await restoreNewest();
    expect(await screen.findByText(en.errors.serverBackupPassword)).toBeTruthy();
    // A failed restore changed nothing, so what the warning says still holds.
    expect(alert.isConnected).toBe(true);
    fireEvent.click(within(alert).getByRole('button', { name: B.keysDismiss }));
    expect(screen.queryByText(fill(B.keysUnreadable, { before: 'hub-before.dump' }))).toBeNull();
  });

  it('shows a wrong password and keeps the backups as they were', async () => {
    const wrong: UiError = { code: 'BACKUP_PASSWORD', key: 'serverBackupPassword', action: 'retry', detail: '' };
    const bridge = fakeBridge({ restoreBackup: vi.fn(async () => Promise.reject(wrong)) });
    renderTab(bridge);
    fireEvent.click(await screen.findByRole('button', { name: `${B.restore} ${when(LOCKED)}` }));
    fireEvent.change(screen.getByLabelText(B.restorePassword), { target: { value: 'nope' } });
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: B.restore }));
    expect(await screen.findByText(en.errors.serverBackupPassword)).toBeTruthy();
    expect(screen.getAllByRole('row')).toHaveLength(3);
  });

  it('backs up now with the database alone while no copy folder is chosen', async () => {
    const bridge = fakeBridge();
    renderTab(bridge);
    fireEvent.click(await screen.findByRole('button', { name: B.now }));
    const ask = screen.getByRole('alertdialog');
    expect(within(ask).getByText(B.noFolderNote)).toBeTruthy();
    expect(within(ask).queryByLabelText(B.password)).toBeNull();
    fireEvent.click(within(ask).getByRole('button', { name: B.start }));
    await waitFor(() => expect(bridge.backUpNow).toHaveBeenCalledWith(false, null));
    expect(await screen.findByText(B.done)).toBeTruthy();
  });

  it('backs up with the settings and a password typed twice once a folder is chosen', async () => {
    const bridge = fakeBridge({ backupSettings: vi.fn(async () => ({ ...SETTINGS, folder: '/Volumes/USB/Gomfeed' })) });
    renderTab(bridge);
    fireEvent.click(await screen.findByRole('button', { name: B.now }));
    const ask = screen.getByRole('alertdialog');
    fireEvent.click(within(ask).getByRole('checkbox', { name: B.withConfig }));
    expect(within(ask).getByText(B.configNoPassword)).toBeTruthy();
    fireEvent.change(within(ask).getByLabelText(B.password), { target: { value: SECRET } });
    fireEvent.change(within(ask).getByLabelText(B.passwordAgain), { target: { value: 'something else' } });
    const go = within(ask).getByRole('button', { name: B.start });
    expect(within(ask).getByText(B.passwordMismatch)).toBeTruthy();
    expect(go.hasAttribute('disabled')).toBe(true);
    fireEvent.change(within(ask).getByLabelText(B.passwordAgain), { target: { value: SECRET } });
    fireEvent.click(go);
    await waitFor(() => expect(bridge.backUpNow).toHaveBeenCalledWith(true, SECRET));
    expect(document.body.innerHTML).not.toContain(SECRET);
  });

  it('shows a backup running beside the server and starts nothing else meanwhile', async () => {
    renderTab(fakeBridge(), { task: 'backup' });
    expect(await screen.findByText(en.server.tasks.backup)).toBeTruthy();
    expect(screen.getByRole('button', { name: B.now }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: `${B.restore} ${when(NEWEST)}` }).hasAttribute('disabled')).toBe(true);
  });

  it('deletes a backup only once asked again', async () => {
    const bridge = fakeBridge();
    renderTab(bridge);
    fireEvent.click(await screen.findByRole('button', { name: `${B.remove} ${when(LOCKED)}` }));
    expect(bridge.deleteBackup).not.toHaveBeenCalled();
    const ask = screen.getByRole('alertdialog');
    expect(ask.textContent).toContain(fill(B.removeTitle, { at: when(LOCKED) }));
    fireEvent.click(within(ask).getByRole('button', { name: B.removeConfirm }));
    await waitFor(() => expect(bridge.deleteBackup).toHaveBeenCalledWith(LOCKED.name));
  });

  it('keeps schedule changes until saved, and drops them when discarded', async () => {
    const bridge = fakeBridge();
    renderTab(bridge);
    await screen.findByRole('switch', { name: B.autoSwitch });
    expect(screen.queryByRole('region', { name: en.control.savebar.label })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: B.weekly }));
    fireEvent.click(await screen.findByRole('button', { name: B.weekdays[4]! }));
    fireEvent.change(screen.getByLabelText(B.at), { target: { value: '03:30' } });
    const bar = await screen.findByRole('region', { name: en.control.savebar.label });
    expect(bar.textContent).toContain(fill(en.control.savebar.count, { count: 3 }));
    // Saving a schedule never restarts the server.
    expect(bar.textContent).not.toContain(en.control.savebar.restarts);
    fireEvent.click(within(bar).getByRole('button', { name: en.control.savebar.save }));
    await waitFor(() =>
      expect(bridge.saveBackupSettings).toHaveBeenCalledWith({ enabled: true, every: 'weekly', weekday: 5, at: '03:30' }, 7, false),
    );
  });

  it('discards schedule changes back to what is saved', async () => {
    const bridge = fakeBridge();
    renderTab(bridge);
    fireEvent.click(await screen.findByRole('switch', { name: B.autoSwitch }));
    const bar = await screen.findByRole('region', { name: en.control.savebar.label });
    fireEvent.click(within(bar).getByRole('button', { name: en.control.savebar.discard }));
    await waitFor(() => expect(screen.queryByRole('region', { name: en.control.savebar.label })).toBeNull());
    expect(screen.getByRole('switch', { name: B.autoSwitch }).getAttribute('aria-checked')).toBe('true');
    expect(bridge.saveBackupSettings).not.toHaveBeenCalled();
  });

  it('copies to a chosen folder, and stops when asked', async () => {
    let folder: string | null = null;
    const bridge = fakeBridge({
      backupSettings: vi.fn(async () => ({ ...SETTINGS, folder })),
      chooseBackupFolder: vi.fn(async () => (folder = '/Volumes/Ổ ngoài/Gomfeed')),
    });
    renderTab(bridge);
    expect(await screen.findByText(B.folderNone)).toBeTruthy();
    // The settings and keys go only with a copy outside this computer.
    expect(screen.getByRole('checkbox', { name: B.withConfig }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: B.choose, description: B.folder }));
    expect(await screen.findByText('/Volumes/Ổ ngoài/Gomfeed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: B.clearFolder }));
    await waitFor(() => expect(bridge.clearBackupFolder).toHaveBeenCalled());
  });

  it('restores a file picked on the disk, saying what it holds first', async () => {
    const chosen: ChosenBackup = {
      name: 'gomfeed-old.gfbackup',
      encrypted: false,
      manifest: { format: 1, kind: 'manual', createdAt: '2026-11-01T08:00:00.000Z', serverVersion: '0.1.8', appVersion: '0.1.8', withConfig: true },
    };
    const bridge = fakeBridge({ chooseBackupFile: vi.fn(async () => chosen) });
    renderTab(bridge);
    fireEvent.click(await screen.findByRole('button', { name: B.fromFile }));
    const ask = await screen.findByRole('alertdialog');
    expect(ask.textContent).toContain(fill(B.fileMade, { at: formatWhen(chosen.manifest!.createdAt, 'en'), version: '0.1.8' }));
    expect(ask.textContent).toContain(B.fileConfig);
    fireEvent.click(within(ask).getByRole('button', { name: B.restore }));
    await waitFor(() => expect(bridge.restoreFromFile).toHaveBeenCalledWith(null));
  });

  it('exports a backup with the settings and a password', async () => {
    const bridge = fakeBridge();
    renderTab(bridge);
    fireEvent.click(await screen.findByRole('button', { name: `${B.export} ${when(NEWEST)}` }));
    const ask = screen.getByRole('alertdialog');
    expect(ask.textContent).toContain(fill(B.exportTitle, { at: when(NEWEST) }));
    fireEvent.click(within(ask).getByRole('checkbox', { name: B.withConfig }));
    fireEvent.change(within(ask).getByLabelText(B.password), { target: { value: SECRET } });
    fireEvent.change(within(ask).getByLabelText(B.passwordAgain), { target: { value: SECRET } });
    fireEvent.click(within(ask).getByRole('button', { name: B.exportStart }));
    await waitFor(() => expect(bridge.exportBackup).toHaveBeenCalledWith(NEWEST.name, true, SECRET));
    expect(await screen.findByText(B.exported)).toBeTruthy();
  });

  it('keeps the Docker move folded until asked for, since few installs need it', async () => {
    const bridge = fakeBridge({});
    renderTab(bridge);
    const card = await screen.findByRole('region', { name: B.dockerTitle });
    await waitFor(() => expect(bridge.dockerChoice).toHaveBeenCalled());
    expect(within(card).queryByRole('button', { name: B.dockerStart })).toBeNull();
    const show = within(card).getByRole('button', { name: B.dockerShow });
    expect(show.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(show);
    expect(await within(card).findByRole('button', { name: B.dockerStart })).toBeTruthy();
    expect(within(card).getByRole('button', { name: B.dockerHide }).getAttribute('aria-expanded')).toBe('true');
  });

  it('asks for the key file a Docker install names before moving its data', async () => {
    const named: DockerChoice = {
      dump: 'gomfeed.dump',
      env: '.env',
      keyFile: null,
      keyFileNamed: './secrets/hub_kek',
      settings: ['APP_URL', 'SMTP_HOST'],
      problem: null,
      ready: false,
    };
    const bridge = fakeBridge({
      dockerChoice: vi.fn(async () => named),
      chooseDockerFile: vi.fn(async () => ({ ...named, keyFile: 'hub_kek', ready: true })),
    });
    renderTab(bridge);
    expect(await screen.findByText(fill(B.dockerKeyNeeded, { file: './secrets/hub_kek' }))).toBeTruthy();
    expect(screen.getByText('APP_URL, SMTP_HOST')).toBeTruthy();
    const start = screen.getByRole('button', { name: B.dockerStart });
    expect(start.hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: B.choose, description: B.dockerKey }));
    await waitFor(() => expect(bridge.chooseDockerFile).toHaveBeenCalledWith('keyFile'));
    await waitFor(() => expect(start.hasAttribute('disabled')).toBe(false));
    fireEvent.click(start);
    const ask = screen.getByRole('alertdialog');
    expect(ask.textContent).toContain(fill(B.restoreTitle, { what: B.dockerWhat }));
    fireEvent.click(within(ask).getByRole('button', { name: B.restore }));
    await waitFor(() => expect(bridge.importDocker).toHaveBeenCalled());
    expect(await screen.findByText(B.dockerDone)).toBeTruthy();
  });

  it('warns on the tab when the keys do not read the data moved from Docker', async () => {
    const ready: DockerChoice = { ...NO_DOCKER, dump: 'gomfeed.dump', env: '.env', keyFile: 'hub_kek', ready: true };
    const bridge = fakeBridge({
      dockerChoice: vi.fn(async () => ready),
      importDocker: vi.fn(async () => ({ keys: 'unreadable' as const, before: 'hub-before.dump' })),
    });
    renderTab(bridge);
    const show = screen.queryByRole('button', { name: B.dockerShow });
    if (show) fireEvent.click(show);
    fireEvent.click(await screen.findByRole('button', { name: B.dockerStart }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: B.restore }));
    const warning = fill(B.keysUnreadable, { before: 'hub-before.dump' });
    expect((await screen.findByRole('alert')).textContent).toContain(warning);
    expect(toasts()).not.toContain(B.dockerDone);
  });

  it('says what is wrong with the Docker files chosen', async () => {
    const problem: UiError = { code: 'DOCKER_KEYS', key: 'serverDockerKeys', action: 'retry', detail: '' };
    renderTab(fakeBridge({ dockerChoice: vi.fn(async () => ({ ...NO_DOCKER, dump: 'gomfeed.dump', env: '.env', problem })) }));
    expect(await screen.findByText(en.errors.serverDockerKeys)).toBeTruthy();
    expect(screen.getByRole('button', { name: B.dockerStart }).hasAttribute('disabled')).toBe(true);
  });

  it('shows the last failed automatic backup', async () => {
    const failed: UiError = { code: 'BACKUP_FAILED', key: 'serverBackupFailed', action: 'copyDetails', detail: '' };
    const bridge = fakeBridge({ serverData: vi.fn(async () => ({ ...DATA, backupError: failed })) });
    renderTab(bridge);
    expect(await screen.findByText(B.failed)).toBeTruthy();
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: en.actions.copyDetails }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(String(writeText.mock.calls[0]![0])).toContain('BACKUP_FAILED');
    expect(bridge.openLink).not.toHaveBeenCalled();
  });
});
