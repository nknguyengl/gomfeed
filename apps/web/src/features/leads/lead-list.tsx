'use client';

import type { Lead } from '@gomfeed/contracts';
import { useFormatter, useTranslations } from 'next-intl';

import { ChannelChip } from '@/components/app/channel-chip';
import { Score } from '@/components/app/score';
import { StatusBadge } from '@/components/app/status-badge';
import { formatDateTime, formatRelative } from '@/lib/format';
import { LEAD_STATUS_TONE } from '@/lib/status-tone';

export interface LeadListProps {
  leads: readonly Lead[];
  now: number;
  selectedId: string | null;
  /** Whether the signed-in member holds the lead. */
  isMine: (lead: Lead) => boolean;
  onSelect: (lead: Lead) => void;
}

/**
 * Leads as cards in the hub's order, best score first; each card opens its lead beside the list.
 * A card is named by what it shows (score, author, status, channel, post), so a screen reader hears
 * the same row a sighted seller sees.
 */
export function LeadList({ leads, now, selectedId, isMine, onSelect }: LeadListProps) {
  const t = useTranslations();
  const format = useFormatter();

  return (
    <ul aria-label={t('leads.list')} className="divide-y">
      {leads.map((lead) => {
        const author = lead.item.author ?? t('common.anonymous');
        return (
          <li key={lead.id}>
            <button
              type="button"
              onClick={() => onSelect(lead)}
              aria-current={lead.id === selectedId ? 'true' : undefined}
              className="hover:bg-muted/50 aria-[current=true]:bg-brand/7 aria-[current=true]:shadow-rail flex w-full cursor-pointer flex-col gap-1.5 px-4 py-3 text-left transition-colors outline-none focus-visible:focus-mark-inset"
            >
              {/* A flex box drops these spaces from the layout; they keep the spoken name's words apart. */}
              <span className="flex items-center gap-2">
                <Score score={lead.score} variant="bar" />{' '}
                <span className="min-w-0 flex-1 truncate text-sm font-semibold">{author}</span>{' '}
                <StatusBadge tone={LEAD_STATUS_TONE[lead.status]}>{t(`states.leadStatus.${lead.status}`)}</StatusBadge>
              </span>{' '}
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <ChannelChip channel={lead.item.channel} />{' '}
                {lead.item.postedAt ? (
                  <time dateTime={lead.item.postedAt} title={formatDateTime(format, lead.item.postedAt)} className="tabular-nums text-muted-foreground">
                    · {formatRelative(format, lead.item.postedAt, now)}
                  </time>
                ) : null}{' '}
                {isMine(lead) ? <StatusBadge tone="info">{t('leads.claimedByYou')}</StatusBadge> : null}
              </span>{' '}
              <span className="text-muted-foreground line-clamp-2 text-sm">{lead.item.text}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
