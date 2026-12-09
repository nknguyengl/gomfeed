'use client';

import type { SystemWorkspaceHealth } from '@gomfeed/contracts';
import { useFormatter, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { KvList } from '@/components/app/kv-list';
import { Panel, PanelHead, PanelTitle } from '@/components/app/panel';
import { RelativeTime } from '@/components/app/relative-time';
import { Badge } from '@/components/reui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useNow } from '@/data/data-source-context';
import { formatCount, formatDateTime } from '@/lib/format';

import { SourceParamsText } from '../source-params';

/**
 * How a workspace runs, under its usage: the last 7 days, the system posts it gets, its
 * own sources and the failing ones, its agents and its social accounts. Read with the workspace, in the same audited read.
 */
export function WorkspaceHealth({ health }: { health: SystemWorkspaceHealth }) {
  return (
    <div className="flex flex-col gap-5">
      <LastSevenDays health={health} />
      <Pool health={health} />
      <Sources health={health} />
      <Agents health={health} />
      <Accounts health={health} />
    </div>
  );
}

function HealthPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Panel>
      <PanelHead>
        <PanelTitle className="text-sm">{title}</PanelTitle>
      </PanelHead>
      {children}
    </Panel>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-muted-foreground px-4 py-6 text-sm">{children}</p>;

function LastSevenDays({ health: { last7Days: d } }: { health: SystemWorkspaceHealth }) {
  const t = useTranslations('admin.workspace.health.last7Days');
  const format = useFormatter();
  const now = useNow();
  return (
    <HealthPanel title={t('title')}>
      <div className="p-4">
        <KvList
          entries={[
            { key: 'newItems', label: t('newItems'), value: formatCount(format, d.newItems) },
            { key: 'leads', label: t('leads'), value: formatCount(format, d.leads) },
            { key: 'hotLeads', label: t('hotLeads'), value: formatCount(format, d.hotLeads) },
            { key: 'lastItemAt', label: t('lastItemAt'), value: <RelativeTime at={d.lastItemAt} now={now} /> },
            { key: 'lastLeadAt', label: t('lastLeadAt'), value: <RelativeTime at={d.lastLeadAt} now={now} /> },
          ]}
        />
      </div>
    </HealthPanel>
  );
}

function Pool({ health: { pool } }: { health: SystemWorkspaceHealth }) {
  const t = useTranslations('admin.workspace.health.pool');
  const format = useFormatter();
  const now = useNow();
  return (
    <HealthPanel title={t('title')}>
      <div className="p-4">
        <KvList
          entries={[
            {
              key: 'subscribed',
              label: t('subscribed'),
              value: pool.subscribed ? <Badge variant="success-light">{t('yes')}</Badge> : <Badge variant="secondary">{t('no')}</Badge>,
            },
            { key: 'lastDeliveredAt', label: t('lastDeliveredAt'), value: <RelativeTime at={pool.lastDeliveredAt} now={now} /> },
            { key: 'optOuts', label: t('optOuts'), value: formatCount(format, pool.optOuts) },
          ]}
        />
      </div>
    </HealthPanel>
  );
}

function Sources({ health: { sources: s } }: { health: SystemWorkspaceHealth }) {
  const t = useTranslations('admin.workspace.health.sources');
  const format = useFormatter();
  const now = useNow();
  return (
    <HealthPanel title={t('title')}>
      <p className="border-subtle flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-3 text-sm">
        <span>{t('summary', { total: formatCount(format, s.total), enabled: formatCount(format, s.enabled), failing: formatCount(format, s.failing) })}</span>
        <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
          {t('lastRead')} <RelativeTime at={s.lastReadAt} now={now} />
        </span>
      </p>
      {s.failingList.length === 0 ? (
        <Empty>{t('noneFailing')}</Empty>
      ) : (
        <>
          <Table aria-label={t('failingLabel')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('columns.source')}</TableHead>
                <TableHead>{t('columns.params')}</TableHead>
                <TableHead>{t('columns.failures')}</TableHead>
                <TableHead>{t('columns.nextRun')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {s.failingList.map((f) => (
                <TableRow key={f.id}>
                  <TableCell className="align-top">
                    <span className="flex min-w-0 flex-col gap-0.5 whitespace-normal">
                      <span className="text-sm">
                        {f.channel}
                        <span className="text-muted-foreground"> · {f.action}</span>
                      </span>
                      {f.label ? <span className="text-muted-foreground text-xs">{f.label}</span> : null}
                    </span>
                  </TableCell>
                  <TableCell className="max-w-80 align-top whitespace-normal">
                    <SourceParamsText params={f.params} />
                  </TableCell>
                  <TableCell className="align-top">
                    <span className="flex flex-col items-start gap-0.5">
                      <Badge variant="destructive-light">{t('failures', { count: f.failCount })}</Badge>
                      {f.lastErrorCode ? <code className="text-muted-foreground font-mono text-xs">{f.lastErrorCode}</code> : null}
                    </span>
                  </TableCell>
                  <TableCell className="align-top">
                    <RelativeTime at={f.nextRunAt} now={now} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {s.failing > s.failingList.length ? (
            <p className="text-muted-foreground border-subtle border-t px-4 py-2.5 text-xs">{t('moreFailing', { shown: s.failingList.length, total: s.failing })}</p>
          ) : null}
        </>
      )}
    </HealthPanel>
  );
}

function Agents({ health: { agents } }: { health: SystemWorkspaceHealth }) {
  const t = useTranslations('admin.workspace.health.agents');
  const now = useNow();
  return (
    <HealthPanel title={t('title')}>
      {agents.length === 0 ? (
        <Empty>{t('none')}</Empty>
      ) : (
        <Table aria-label={t('title')}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('columns.machine')}</TableHead>
              <TableHead>{t('columns.version')}</TableHead>
              <TableHead>{t('columns.status')}</TableHead>
              <TableHead>{t('columns.writes')}</TableHead>
              <TableHead>{t('columns.jobs')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {agents.map((a) => (
              <TableRow key={a.id}>
                <TableCell>
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-sm">{a.hostname}</span>
                    <span className="text-muted-foreground text-xs">{a.os}</span>
                  </span>
                </TableCell>
                <TableCell className="font-mono text-xs">{a.version}</TableCell>
                <TableCell>
                  {a.online ? (
                    <Badge variant="success-light">{t('online')}</Badge>
                  ) : a.lastSeenAt ? (
                    <span className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="destructive-light">{t('offline')}</Badge>
                      <RelativeTime at={a.lastSeenAt} now={now} />
                    </span>
                  ) : (
                    <Badge variant="secondary">{t('neverSeen')}</Badge>
                  )}
                </TableCell>
                <TableCell className="text-sm">{a.writes ? t('writes') : t('readsOnly')}</TableCell>
                <TableCell className="text-sm">{t('jobs', { count: a.runningJobs })}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </HealthPanel>
  );
}

function Accounts({ health: { accounts } }: { health: SystemWorkspaceHealth }) {
  const t = useTranslations('admin.workspace.health.accounts');
  const format = useFormatter();
  const now = useNow();
  return (
    <HealthPanel title={t('title')}>
      {accounts.length === 0 ? (
        <Empty>{t('none')}</Empty>
      ) : (
        <Table aria-label={t('title')}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('columns.account')}</TableHead>
              <TableHead>{t('columns.agent')}</TableHead>
              <TableHead>{t('columns.status')}</TableHead>
              <TableHead>{t('columns.lastError')}</TableHead>
              <TableHead>{t('columns.runsToday')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {accounts.map((a) => (
              <TableRow key={a.id}>
                <TableCell>
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-sm">
                      {a.handle}
                      <span className="text-muted-foreground"> · {a.platform}</span>
                    </span>
                    {a.label ? <span className="text-muted-foreground truncate text-xs">{a.label}</span> : null}
                  </span>
                </TableCell>
                <TableCell className="text-sm">{a.agentHostname ?? <span className="text-muted-foreground">{t('noAgent')}</span>}</TableCell>
                <TableCell>
                  <span className="flex flex-col items-start gap-0.5">
                    {a.lockedUntil ? (
                      <Badge variant="destructive-light">{t('locked', { time: formatDateTime(format, a.lockedUntil) })}</Badge>
                    ) : (
                      <Badge variant="success-light">{t('ok')}</Badge>
                    )}
                    {a.strikes > 0 ? <span className="text-muted-foreground text-xs">{t('strikes', { count: a.strikes })}</span> : null}
                  </span>
                </TableCell>
                <TableCell>
                  {a.lastErrorCode ? (
                    <span className="flex flex-col gap-0.5">
                      <code className="font-mono text-xs">{a.lastErrorCode}</code>
                      <RelativeTime at={a.lastErrorAt} now={now} />
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className="text-sm tabular-nums">{t('runs', { used: formatCount(format, a.runsToday), cap: formatCount(format, a.dailyRunCap) })}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </HealthPanel>
  );
}
