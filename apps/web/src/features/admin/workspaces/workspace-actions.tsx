'use client';

import { type SystemWorkspaceDetail } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { useHubFetcher } from '@/data/data-source-context';
import { restoreSystemWorkspace } from '@/data/hub/system/workspaces';
import { systemKey } from '@/data/queries';

import { ReasonDialog } from '../shared/reason-dialog';

/**
 * The write a system admin makes on one workspace: restoring it while it waits for its purge. It
 * asks a reason, then the detail and the list read again, as does the audit trail.
 */
export function WorkspaceActions({ workspace }: { workspace: SystemWorkspaceDetail }) {
  const t = useTranslations('admin.workspaceActions');
  const [open, setOpen] = useState(false);
  if (!workspace.deletedAt) return null;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('label')}>
        <Button type="button" onClick={() => setOpen(true)}>
          {t('restore.open')}
        </Button>
      </div>
      {open ? <RestoreDialog workspace={workspace} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** Every read that shows the workspace: its detail, the list, and the audit trail. */
const STALE = [systemKey('workspaces')];

function RestoreDialog({ workspace: w, onClose }: { workspace: SystemWorkspaceDetail; onClose: () => void }) {
  const t = useTranslations('admin.workspaceActions.restore');
  const fetcher = useHubFetcher();
  return (
    <ReasonDialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={t('title', { name: w.name })}
      description={t('description')}
      confirmLabel={t('confirm')}
      invalidate={STALE}
      submit={(confirmation) => restoreSystemWorkspace(fetcher, w.id, confirmation)}
      onDone={() => toast(t('done', { name: w.name }))}
    />
  );
}
