'use client';

import type { AgentSummary, SocialAccount, Source } from '@gomfeed/contracts';
import { TriangleAlertIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';

import { LinkButton } from '@/components/app/link-button';
import { StatusBadge, TONE_CLASS } from '@/components/app/status-badge';
import { Badge } from '@/components/reui/badge';
import { type Attention, attentionItems } from '@/data/dashboard-view';
import { useErrorText } from '@/lib/error-text';
import { formatDateTime, formatRelative } from '@/lib/format';
import { useSourceName, platformName } from '@/lib/source-display';

import { DashboardCard, DashboardEmpty, DashboardList } from './dashboard-card';

/** Rows shown before the rest fold into a count. */
const VISIBLE = 5;

function useAttentionText(now: number) {
  const t = useTranslations('dashboard.attention');
  const format = useFormatter();
  const errorText = useErrorText();
  const sourceName = useSourceName();
  return (item: Attention): { title: string; detail: string } => {
    switch (item.kind) {
      case 'account': {
        const title = `${platformName(item.account.platform)} · ${item.account.handle}`;
        return item.reason === 'error'
          ? { title, detail: t('accountError', { reason: errorText(item.code).text }) }
          : { title, detail: t('accountLocked', { time: formatDateTime(format, item.until) }) };
      }
      case 'agent': {
        const { agent } = item;
        const title = t('agentName', { hostname: agent.hostname });
        if (item.reason === 'revoked') return { title, detail: t('agentRevoked') };
        if (item.reason === 'outdated') return { title, detail: t('agentOutdated', { version: agent.version }) };
        return {
          title,
          detail: agent.lastSeenAt ? t('agentOffline', { time: formatRelative(format, agent.lastSeenAt, now) }) : t('agentOfflineNever'),
        };
      }
      case 'source':
        return {
          title: sourceName(item.source),
          detail: t('sourceFailing', { count: item.source.failCount, reason: errorText(item.source.lastRun?.errorCode).text }),
        };
    }
  };
}

const keyOf = (item: Attention) =>
  item.kind === 'account' ? item.account.id : item.kind === 'agent' ? item.agent.id : item.source.id;

export interface AttentionCardProps {
  ws: string;
  agents: readonly AgentSummary[];
  accounts: readonly SocialAccount[];
  sources: readonly Source[];
  now: number;
}

/** Accounts, agents and sources that stop collection, errors first. */
export function AttentionCard({ ws, agents, accounts, sources, now }: AttentionCardProps) {
  const t = useTranslations('dashboard.attention');
  const tc = useTranslations('common');
  const textOf = useAttentionText(now);
  const items = attentionItems(agents, accounts, sources, now);
  const hidden = items.length - VISIBLE;
  const worst = items[0]?.tone ?? 'ok';

  return (
    <DashboardCard
      title={t('title')}
      description={t('description')}
      action={items.length ? <StatusBadge tone={worst}>{t('count', { count: items.length })}</StatusBadge> : undefined}
    >
      {items.length ? (
        <DashboardList label={t('title')}>
          {items.slice(0, VISIBLE).map((item) => {
            const { title, detail } = textOf(item);
            return (
              <li key={keyOf(item)} className="flex items-center gap-3 px-4 py-2.5">
                <Badge variant="secondary" size="xl" aria-hidden className={TONE_CLASS[item.tone]}>
                  <TriangleAlertIcon />
                </Badge>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-semibold">{title}</span>
                  <span className="text-muted-foreground text-xs">{detail}</span>
                </div>
                {item.kind === 'source' ? (
                  <LinkButton variant="outline" href={`/w/${ws}/sources`}>
                    {tc('open')}
                  </LinkButton>
                ) : null}
              </li>
            );
          })}
          {hidden > 0 ? <li className="text-muted-foreground px-4 py-2.5 text-xs">{t('more', { count: hidden })}</li> : null}
        </DashboardList>
      ) : (
        <DashboardEmpty>{t('empty')}</DashboardEmpty>
      )}
    </DashboardCard>
  );
}
