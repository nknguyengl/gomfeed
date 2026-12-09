import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { Badge } from '@/components/reui/badge';
import { cn } from '@/lib/utils';

export interface EmptyPreviewProps {
  /** One sentence on what the real rows will hold. */
  caption: string;
  /** The sample rows, each a `PreviewRow`. */
  children: ReactNode;
}

/**
 * A faded sample of the rows a list shows once it has data, labeled as an example. It is decoration
 * only: hidden from assistive tech and out of reach of pointer and keyboard, so an empty page still
 * reads as its title, description and action.
 */
export function EmptyPreview({ caption, children }: EmptyPreviewProps) {
  const t = useTranslations('states.preview');
  return (
    <div aria-hidden inert data-slot="empty-preview" className="pointer-events-none flex w-full max-w-xl flex-col gap-2 text-left select-none">
      <div className="flex items-center gap-2">
        <Badge variant="outline">{t('label')}</Badge>
        <span className="text-muted-foreground text-xs">{caption}</span>
      </div>
      <div className="bg-card divide-y rounded-lg border opacity-50">{children}</div>
    </div>
  );
}

/** One sample row, laid out like a list row: a line of parts above an optional snippet. */
export function PreviewRow({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex flex-col gap-1.5 px-4 py-3', className)}>{children}</div>;
}

/** The snippet line under a sample row's parts. */
export function PreviewText({ children }: { children: string }) {
  return <span className="text-muted-foreground line-clamp-2 text-sm">{children}</span>;
}
