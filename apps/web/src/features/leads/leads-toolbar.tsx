'use client';

import { CHANNELS, LEAD_STATUSES } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';
import { useQueryStates } from 'nuqs';

import { FacetedFilter, type FacetedFilterProps } from '@/components/data-table/data-table-faceted-filter';
import { DataTableResetButton } from '@/components/data-table/data-table-toolbar';
import { MobileFilters } from '@/components/data-table/mobile-filters';
import { useIsMobile } from '@/hooks/use-mobile';
import { leadsSearchParams, SINCE_PRESETS } from '@/lib/search-params';
import { useChannelName } from '@/lib/source-display';

import { useWorkspaceMembers } from './lead-members';

const SCORE_PRESETS = [0.5, 0.6, 0.7, 0.8, 0.9] as const;
// "Any time" is the filter left off, so it is no choice of its own.
const SINCE_CHOICES = SINCE_PRESETS.filter((value) => value !== 'all');

/**
 * The filters the hub applies: one status, who holds the lead, the lowest score, the channel and
 * when the lead was detected, each written to the URL. A member or score that came in the URL but is not offered stays as its own option.
 */
export function LeadsToolbar({ ws }: { ws: string }) {
  const t = useTranslations();
  const channelName = useChannelName();
  const isMobile = useIsMobile();
  const members = useWorkspaceMembers(ws);
  const [{ status, assignee, minScore, channel, since }, setParams] = useQueryStates(leadsSearchParams);

  const assigneeOptions = [
    { value: 'me', label: t('leads.toolbar.me') },
    { value: 'none', label: t('leads.toolbar.unassigned') },
    ...members.options.map((m) => ({ value: m.id, label: m.name })),
  ];
  if (assignee && !assigneeOptions.some((o) => o.value === assignee)) {
    assigneeOptions.push({ value: assignee, label: t(members.loaded ? 'leads.toolbar.formerMember' : 'leads.toolbar.aMember') });
  }
  const scores: number[] = [...SCORE_PRESETS];
  if (minScore !== null && !scores.includes(minScore)) scores.push(minScore);
  scores.sort((a, b) => a - b);
  const filtered = status !== null || assignee !== null || minScore !== null || channel !== null || since !== 'all';

  const reset = () => void setParams({ status: null, assignee: null, minScore: null, channel: null, since: 'all' });
  const filters: FacetedFilterProps[] = [
    {
      title: t('leads.toolbar.status'),
      options: LEAD_STATUSES.map((value) => ({ value, label: t(`states.leadStatus.${value}`) })),
      value: status ? [status] : [],
      onValueChange: ([next]) => void setParams({ status: LEAD_STATUSES.find((value) => value === next) ?? null }),
    },
    {
      title: t('leads.toolbar.assignee'),
      options: assigneeOptions,
      value: assignee ? [assignee] : [],
      onValueChange: ([next]) => void setParams({ assignee: next ?? null }),
    },
    {
      title: t('leads.toolbar.minScore'),
      options: scores.map((score) => ({ value: String(score), label: t('leads.toolbar.atLeast', { score: Math.round(score * 100) }) })),
      value: minScore === null ? [] : [String(minScore)],
      onValueChange: ([next]) => void setParams({ minScore: next === undefined ? null : Number(next) }),
    },
    {
      title: t('leads.toolbar.channel'),
      options: CHANNELS.map((value) => ({ value, label: channelName(value) })),
      value: channel ? [channel] : [],
      onValueChange: ([next]) => void setParams({ channel: CHANNELS.find((value) => value === next) ?? null }),
    },
    {
      title: t('leads.toolbar.since'),
      options: SINCE_CHOICES.map((value) => ({ value, label: t(`states.since.${value}`) })),
      value: since === 'all' ? [] : [since],
      onValueChange: ([next]) => void setParams({ since: SINCE_CHOICES.find((value) => value === next) ?? 'all' }),
    },
  ];

  const controls = filters.map((filter) => <FacetedFilter key={filter.title} {...filter} />);

  if (isMobile) return <MobileFilters onReset={reset}>{controls}</MobileFilters>;
  // Hidden by the stylesheet on a phone until the width is known, so the desktop row never flashes there.
  return (
    <div className="flex flex-wrap items-center gap-2 max-md:hidden">
      {controls}
      {filtered ? <DataTableResetButton onClick={reset} /> : null}
    </div>
  );
}
