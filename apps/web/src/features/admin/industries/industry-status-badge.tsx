import type { IndustryStatus } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';

import { Badge } from '@/components/reui/badge';

const VARIANT = { pending: 'warning-light', approved: 'success-light', rejected: 'destructive-light', retired: 'secondary' } as const;

export function IndustryStatusBadge({ status }: { status: IndustryStatus }) {
  const t = useTranslations('admin.industries.status');
  return <Badge variant={VARIANT[status]}>{t(status)}</Badge>;
}
