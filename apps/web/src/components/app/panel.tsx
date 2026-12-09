import type { ComponentProps } from 'react';

import { cn } from '@/lib/utils';

import { Card } from '@/components/ui/card';

/**
 * The DS card that holds a list or a detail: a hairline edge, no drop shadow, and parts split by
 * subtle rules. The parts below give it the DS toolbar, title row, sections and count foot.
 */
export function Panel({ className, ...props }: ComponentProps<typeof Card>) {
  return <Card className={cn('gap-0 py-0', className)} {...props} />;
}

/** The filters above a list. */
export function PanelToolbar({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('border-subtle border-b px-4 py-3', className)} {...props} />;
}

/** The title row of a detail card, with room for a close button at the end. */
export function PanelHead({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('border-subtle flex items-center justify-between gap-2 border-b px-4 py-3.5', className)} {...props} />;
}

export function PanelTitle({ className, ...props }: ComponentProps<'h2'>) {
  return <h2 className={cn('text-h2 font-semibold tracking-tight', className)} {...props} />;
}

/** One block of a detail; the last one has no rule under it. */
export function PanelSection({ className, ...props }: ComponentProps<'section'>) {
  return <section className={cn('border-subtle flex flex-col gap-2.5 border-b p-4 last:border-b-0', className)} {...props} />;
}

/** The count and paging under a list. */
export function PanelFoot({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('border-subtle text-muted-foreground flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5 text-xs', className)}
      {...props}
    />
  );
}
