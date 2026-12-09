import type { MyWorkspace } from '@gomfeed/contracts';
import { ChevronRightIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { Badge } from '@/components/reui/badge';

/** Links to every workspace of the user; opening one is plain navigation to `/w/<id>`. */
export function WorkspaceList({ workspaces }: { workspaces: readonly Pick<MyWorkspace, 'id' | 'name' | 'role'>[] }) {
  const t = useTranslations();
  if (workspaces.length === 0) return <p className="text-muted-foreground text-sm">{t('auth.workspaces.empty')}</p>;
  return (
    <ul className="flex flex-col divide-y rounded-lg border" aria-label={t('auth.workspaces.listLabel')}>
      {workspaces.map((w) => (
        <li key={w.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
          <Link href={`/w/${w.id}`} className="flex min-w-0 items-center gap-1 text-sm font-medium hover:underline">
            <span className="truncate">{w.name}</span>
            <ChevronRightIcon className="text-muted-foreground size-4 shrink-0" aria-hidden />
          </Link>
          <Badge variant="secondary">{t(`shell.role.${w.role}`)}</Badge>
        </li>
      ))}
    </ul>
  );
}
