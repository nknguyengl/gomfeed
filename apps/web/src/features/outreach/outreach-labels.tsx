'use client';

import type { OutreachPostState } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';

import { StatusBadge } from '@/components/app/status-badge';
import { POST_STATE_TONE } from '@/lib/status-tone';

export function PostStateBadge({ state }: { state: OutreachPostState }) {
  const t = useTranslations('states.postState');
  return <StatusBadge tone={POST_STATE_TONE[state]}>{t(state)}</StatusBadge>;
}

/** Who approved a write: nobody for an auto-post, you, a member by name, or a member who left. */
export function useApproverName(nameOf: (memberId: string) => string | null, me: string | null) {
  const t = useTranslations('outreach.approver');
  return (approvedBy: string | null) => {
    if (approvedBy === null) return t('auto');
    if (approvedBy === me) return t('you');
    return nameOf(approvedBy) ?? t('formerMember');
  };
}
