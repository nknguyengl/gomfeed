'use client';

import { type Lead, SCORE_WEIGHTS, type ScoreBreakdown } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';

import { Score } from '@/components/app/score';

// Heaviest criteria first, as the score is mostly made of them.
const CRITERIA = (Object.keys(SCORE_WEIGHTS) as (keyof ScoreBreakdown)[]).sort((a, b) => SCORE_WEIGHTS[b] - SCORE_WEIGHTS[a]);

/** The lead's score, the model's reason for it and each criterion as a bar out of 100. */
export function LeadScore({ lead }: { lead: Pick<Lead, 'score' | 'scoreBreakdown' | 'scoreReason'> }) {
  const t = useTranslations('leads.detail');
  const { scoreBreakdown: breakdown } = lead;

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{t('score')}</h3>
        <Score score={lead.score} variant="bar" size="lg" />
      </div>
      {lead.scoreReason ? <p className="text-muted-foreground text-sm">{lead.scoreReason}</p> : null}
      {breakdown ? (
        <ul className="flex flex-col gap-2">
          {CRITERIA.map((key) => {
            const value = Math.round(breakdown[key] * 100);
            return (
              <li key={key} className="grid grid-cols-[8.75rem_minmax(0,1fr)_2.25rem] items-center gap-2.5 text-xs max-sm:grid-cols-[7rem_minmax(0,1fr)_2rem]">
                <span className="text-muted-foreground">{t(`criteria.${key}`)}</span>
                <span aria-hidden className="bg-surface-raised h-1.5 overflow-hidden rounded-full">
                  <span className="bg-brand block h-full rounded-full" style={{ width: `${value}%` }} />
                </span>
                <span className="text-right font-mono tabular-nums">{value}</span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-muted-foreground text-sm">{t('unscored')}</p>
      )}
    </section>
  );
}
