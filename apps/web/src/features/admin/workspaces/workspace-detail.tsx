'use client';

import type { SystemWorkspaceDetail } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import { ScrollTextIcon } from 'lucide-react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';

import { ErrorState } from '@/components/app/error-state';
import { KvList } from '@/components/app/kv-list';
import { LinkButton } from '@/components/app/link-button';
import { NotFoundState } from '@/components/app/not-found-state';
import { Panel } from '@/components/app/panel';
import { TableSkeleton } from '@/components/app/table-skeleton';
import { Badge } from '@/components/reui/badge';
import { useHubFetcher } from '@/data/data-source-context';
import { isHubError } from '@/data/hub/errors';
import { systemWorkspaceQuery } from '@/data/queries';
import { formatCount, formatDate, formatDateTime } from '@/lib/format';
import { errorDetailsOf } from '@/lib/describe-error';

import { useAdminDescribeError } from '../admin-error';
import { industryName } from '../industry-name';
import { ReloadButton } from '../reload-button';
import { WorkspaceActions } from './workspace-actions';
import { WorkspaceHealth } from './workspace-health';

/**
 * One workspace as the back office sees it: this period's LLM usage, owners, and
 * how it runs. The hub records every read of it, so it is read once when the page opens and again
 * only on request.
 */
export function WorkspaceDetail({ id }: { id: string }) {
  const t = useTranslations('admin.workspace');
  const describe = useAdminDescribeError();
  const query = useQuery(systemWorkspaceQuery(useHubFetcher(), id));
  const workspace = query.data;

  if (isHubError(query.error, 'NOT_FOUND')) return <NotFoundState signedIn />;
  if (query.isError && !workspace) {
    return (
      <Panel>
        <ErrorState title={t('loadFailed')} message={describe(query.error)} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />
      </Panel>
    );
  }
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <ReloadButton onReload={() => void query.refetch()} pending={query.isFetching} />
        <LinkButton variant="ghost" href={`/admin/audit?workspace=${id}`}>
          <ScrollTextIcon data-icon="inline-start" aria-hidden />
          {t('openAudit')}
        </LinkButton>
        {workspace ? <WorkspaceActions workspace={workspace} /> : null}
      </div>
      {workspace ? (
        <>
          <WorkspaceFacts workspace={workspace} />
          <WorkspaceHealth health={workspace.health} />
        </>
      ) : (
        <TableSkeleton rows={6} />
      )}
    </div>
  );
}

function WorkspaceFacts({ workspace: w }: { workspace: SystemWorkspaceDetail }) {
  const t = useTranslations('admin');
  const format = useFormatter();
  const locale = useLocale();
  const none = <span className="text-muted-foreground">—</span>;

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Panel className="p-5">
        <h2 className="mb-3 text-sm font-semibold">{t('workspace.overview')}</h2>
        <KvList
          entries={[
            { key: 'name', label: t('workspaces.columns.name'), value: w.name },
            { key: 'slug', label: t('workspace.slug'), value: <span className="font-mono text-xs">{w.slug}</span> },
            { key: 'id', label: t('workspace.id'), value: <span className="font-mono text-xs break-all">{w.id}</span> },
            {
              key: 'state',
              label: t('workspaces.columns.state'),
              value: w.deletedAt ? (
                <span className="flex flex-wrap items-center gap-2">
                  <Badge variant="destructive-light">{t('workspaces.state.deleted')}</Badge>
                  {w.purgeAfter ? <span className="text-muted-foreground text-xs">{t('workspaces.purgeAfter', { date: formatDate(format, w.purgeAfter) })}</span> : null}
                </span>
              ) : (
                <Badge variant="success-light">{t('workspaces.state.active')}</Badge>
              ),
            },
            { key: 'industry', label: t('workspaces.columns.industry'), value: w.industry ? industryName(w.industry, locale) : none },
            { key: 'timezone', label: t('workspace.timezone'), value: w.timezone },
            { key: 'members', label: t('workspaces.columns.members'), value: formatCount(format, w.memberCount) },
            { key: 'createdAt', label: t('workspaces.columns.createdAt'), value: formatDateTime(format, w.createdAt) },
            {
              key: 'owners',
              label: t('workspace.owners'),
              value: w.owners.length ? (
                <ul className="flex flex-col gap-0.5">
                  {w.owners.map((owner) => (
                    <li key={owner.id} className="min-w-0 break-all">
                      {owner.name ? `${owner.name} · ` : ''}
                      <span className="text-muted-foreground">{owner.email}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                none
              ),
            },
          ]}
        />
      </Panel>
      <Panel className="p-5">
        <h2 className="mb-3 text-sm font-semibold">{t('workspace.usage.title')}</h2>
        <KvList
          entries={[
            { key: 'classify', label: t('workspace.usage.classify'), value: formatCount(format, w.usage.classify) },
            { key: 'lead', label: t('workspace.usage.lead'), value: formatCount(format, w.usage.lead) },
            {
              key: 'period',
              label: t('workspace.usage.period'),
              value: t('workspace.usage.periodRange', { from: formatDate(format, w.usage.countedFrom), to: formatDate(format, w.usage.resetsAt) }),
            },
          ]}
        />
      </Panel>
    </div>
  );
}
