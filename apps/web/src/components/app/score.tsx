import { HOT_SCORE } from '@gomfeed/contracts';
import { cn } from '@/lib/utils';
import { useTranslations } from 'next-intl';

/** From this score up a lead is a strong match: a hot lead, shown in the warm accent. */
export const HIGH_SCORE = HOT_SCORE;

export interface ScoreProps {
  score: number | null;
  /** `bar` is a short track filled to the score with the number beside it; `chip` is the compact box. */
  variant?: 'bar' | 'chip';
  /** The bar's track: short in lists, wider in a lead's detail. */
  size?: 'default' | 'lg';
}

/** A lead's match score, 0–1, shown as 0–100; an unscored lead shows a dash. */
export function Score({ score, variant = 'chip', size = 'default' }: ScoreProps) {
  const t = useTranslations('states.score');
  const value = score === null ? null : Math.round(score * 100);
  const high = score !== null && score >= HIGH_SCORE;
  // A generic span cannot carry an accessible name, so the spoken label sits beside the digits.
  const label = <span className="sr-only">{value === null ? t('none') : t('value', { value })}</span>;

  if (variant === 'bar') {
    return (
      <span data-high={high ? '' : undefined} data-variant="bar" className="inline-flex shrink-0 items-center gap-2">
        {value === null ? null : (
          <span aria-hidden data-slot="score-track" className={cn('bg-muted h-1.5 overflow-hidden rounded-full', size === 'lg' ? 'w-24' : 'w-12')}>
            <span data-slot="score-fill" className={cn('block h-full rounded-full', high ? 'bg-hot' : 'bg-primary')} style={{ width: `${value}%` }} />
          </span>
        )}
        <span aria-hidden className={cn('min-w-6 text-right text-xs tabular-nums', high ? 'text-hot font-semibold' : 'text-muted-foreground font-medium')}>
          {value ?? '—'}
        </span>
        {label}
      </span>
    );
  }

  return (
    <span
      data-high={high ? '' : undefined}
      className={cn(
        'bg-surface-raised inline-flex h-5.5 min-w-9 items-center justify-center rounded-sm border px-1.5 font-mono text-xs font-semibold tabular-nums',
        'data-high:border-hot/30 data-high:bg-hot-bg data-high:text-hot',
      )}
    >
      <span aria-hidden>{value ?? '—'}</span>
      {label}
    </span>
  );
}
