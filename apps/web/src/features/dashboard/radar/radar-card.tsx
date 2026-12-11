'use client';

import type { Source } from '@gomfeed/contracts';
import { CheckIcon, HandIcon, MessageCircleIcon, ReplyIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { BrandLogo } from '@gomfeed/web-kit/brand-logo';

import { Button } from '@/components/ui/button';
import { holderState, nowFor, type RadarLead, radarTag } from '@/data/radar-view';
import { canClaim } from '@/features/leads/lead-holder';
import type { WorkspaceMembers } from '@/features/leads/lead-members';
import { phoneOf } from '@/features/leads/lead-phone';
import { useClaimLead } from '@/features/leads/use-claim-lead';
import { formatDateTime, formatRelative } from '@/lib/format';
import { useCan } from '@/lib/permissions';
import { useChannelName, useSourceName } from '@/lib/source-display';
import { cn } from '@/lib/utils';

import { RadarTag } from './radar-tag';

/** A lead counts as just caught, and says "Mới", for this long. */
const FRESH_MS = 60_000;

/** Where the lead sheet opens: at the top, or at the contact block. */
export type OpenAt = 'top' | 'contact';

export interface RadarCardProps {
  ws: string;
  lead: RadarLead;
  sources: readonly Source[];
  now: number;
  me: string | null;
  members: WorkspaceMembers;
  lit: boolean;
  onLight: (id: string | null) => void;
  onOpen: (id: string, at?: OpenAt) => void;
}

/**
 * A lead in the dock: channel, age and fit; who wrote and where it was read; two lines of the post;
 * whether they left a number. Reply opens the sheet, Zalo opens it at the contact, and Claim takes
 * the lead for the signed-in member.
 */
export function RadarCard({ ws, lead, sources, now, me, members, lit, onLight, onOpen }: RadarCardProps) {
  const t = useTranslations('dashboard.radar.card');
  const channelName = useChannelName();
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const sourceName = useSourceName();
  const mayClaim = useCan('lead:claim');
  const claim = useClaimLead(ws, lead, me);
  const author = lead.item.author ?? tCommon('anonymous');
  const source = sources.find((s) => lead.sourceIds.includes(s.id));
  const phone = phoneOf(lead.item.text);
  const holder = holderState(lead, me);
  const fresh = now - Date.parse(lead.detectedAt) < FRESH_MS;
  const holderName = lead.assignee && holder === 'taken' ? members.nameOf(lead.assignee) : null;

  return (
    <li
      data-lead={lead.id}
      data-lit={lit ? '' : undefined}
      className={cn(
        'bg-card flex min-h-44 min-w-0 flex-col gap-2 rounded-xl p-3.5 shadow-card transition-shadow',
        lit && (radarTag(lead.score) === 'hot' ? 'ring-hot ring-2' : 'ring-primary ring-2'),
      )}
      onPointerEnter={() => onLight(lead.id)}
      onPointerLeave={() => onLight(null)}
      onFocus={() => onLight(lead.id)}
      onBlur={(event) => (event.currentTarget.contains(event.relatedTarget) ? undefined : onLight(null))}
    >
      <div className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
        <BrandLogo name={lead.item.channel} />
        <span className="whitespace-nowrap">{channelName(lead.item.channel)}</span>·
        <time dateTime={lead.detectedAt} title={formatDateTime(format, lead.detectedAt)} className="whitespace-nowrap tabular-nums">
          {formatRelative(format, lead.detectedAt, nowFor(lead, now))}
        </time>
        <RadarTag score={lead.score} className="ms-auto" />
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <b className="truncate font-semibold">{author}</b>
        {fresh ? <span className="bg-primary text-primary-foreground shrink-0 rounded-full px-1.5 py-0.5 text-xs font-medium">{t('new')}</span> : null}
      </div>
      {source ? <span className="text-muted-foreground -mt-1.5 truncate text-xs">{sourceName(source)}</span> : null}
      <p className="text-muted-foreground line-clamp-2 text-sm">{lead.item.text}</p>
      {phone ? (
        <span className="bg-tone-info-bg text-tone-info self-start rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap">{t('phone')}</span>
      ) : null}
      <div className="mt-auto flex flex-wrap items-center gap-1.5">
        <Button variant="secondary" onClick={() => onOpen(lead.id)}>
          <ReplyIcon data-icon="inline-start" aria-hidden />
          {t('reply')}
        </Button>
        {phone ? (
          <Button variant="ghost" aria-label={t('zaloLabel', { author })} onClick={() => onOpen(lead.id, 'contact')}>
            <MessageCircleIcon data-icon="inline-start" aria-hidden />
            {t('zalo')}
          </Button>
        ) : null}
        {holder === 'mine' ? (
          <span className="bg-ok-bg text-ok inline-flex h-9 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium">
            <CheckIcon aria-hidden className="size-4" />
            {t('claimed')}
          </span>
        ) : holder === 'taken' ? (
          <span className="text-muted-foreground truncate text-xs">{holderName ? t('heldBy', { name: holderName }) : t('heldByOther')}</span>
        ) : mayClaim && canClaim(lead) ? (
          <Button variant="ghost" loading={claim.isPending} onClick={() => claim.mutate('claim')}>
            <HandIcon data-icon="inline-start" aria-hidden />
            {t('claim')}
          </Button>
        ) : null}
      </div>
    </li>
  );
}
