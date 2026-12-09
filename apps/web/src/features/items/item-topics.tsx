'use client';

import type { Topic } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';

import { Badge } from '@/components/reui/badge';

/** The classifier's topics as tags; a dash for none, and a note when the post is not classified yet. */
export function ItemTopics({ topics }: { topics: readonly Topic[] | null }) {
  const t = useTranslations('items');
  if (topics === null) return <span className="text-muted-foreground text-xs">{t('unclassified')}</span>;
  if (!topics.length) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {topics.map((topic) => (
        <Badge key={topic} variant="outline">
          {t(`topics.${topic}`)}
        </Badge>
      ))}
    </span>
  );
}
