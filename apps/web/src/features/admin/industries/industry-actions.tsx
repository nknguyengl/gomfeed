'use client';

import { IndustryId, type SystemIndustryDetail } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';

import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { Button } from '@/components/ui/button';
import { useHubFetcher } from '@/data/data-source-context';
import { retireSystemIndustry, reviewSystemIndustry, setSystemIndustryPriority } from '@/data/hub/system/industries';
import { listSystemWorkspaces } from '@/data/hub/system/workspaces';
import { systemKey } from '@/data/queries';
import { formatCount } from '@/lib/format';

import { RequestSearchButton } from '../discovery/request-search';
import { industryName } from '../industry-name';
import { useIndustryOptions } from '../industry-options';
import { ReasonDialog } from '../shared/reason-dialog';

/** The catalog, this industry, and the workspaces that may have moved. */
const STALE = [systemKey('industries'), systemKey('workspaces'), systemKey('pool-feeds')];

/** How many workspaces use an industry: the workspace list filtered by it, one row a page for its total. */
export function useIndustryWorkspaceCount(industryId: string, enabled: boolean): number | undefined {
  const fetcher = useHubFetcher();
  const { data } = useQuery({
    queryKey: systemKey('workspaces', 'count', industryId),
    queryFn: ({ signal }) => listSystemWorkspaces(fetcher, { page: 1, perPage: 1, industryId }, signal),
    enabled,
    staleTime: 0,
  });
  return data?.total;
}

type Action = 'approve' | 'reject' | 'retire' | 'priority';

/**
 * Review of a pending industry, making an approved one priority or not, asking for a group search of
 * one the finder searches, and retiring one still offered; editing the profile is the caller's.
 */
export function IndustryActions({ industry, onEdit }: { industry: SystemIndustryDetail; onEdit: () => void }) {
  const t = useTranslations('admin.industryActions');
  const [open, setOpen] = useState<Action | null>(null);
  const close = () => setOpen(null);
  const retirable = industry.status === 'approved' || industry.status === 'pending';

  return (
    <>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('label')}>
        <Button type="button" variant="outline" onClick={onEdit}>
          {t('edit.open')}
        </Button>
        {industry.status === 'pending' ? (
          <>
            <Button type="button" onClick={() => setOpen('approve')}>
              {t('review.approve')}
            </Button>
            <Button type="button" variant="outline" onClick={() => setOpen('reject')}>
              {t('review.reject')}
            </Button>
          </>
        ) : null}
        {industry.status === 'approved' ? (
          <Button type="button" variant="outline" onClick={() => setOpen('priority')}>
            {t(industry.priority ? 'priority.unset' : 'priority.set')}
          </Button>
        ) : null}
        {industry.status === 'approved' && (industry.priority || industry.workspaces > 0) ? <RequestSearchButton industryId={industry.id} /> : null}
        {retirable ? (
          <Button type="button" variant="destructive" onClick={() => setOpen('retire')}>
            {t('retire.open')}
          </Button>
        ) : null}
      </div>
      {open === 'approve' || open === 'reject' ? <ReviewDialog industry={industry} decision={open === 'approve' ? 'approved' : 'rejected'} onClose={close} /> : null}
      {open === 'retire' ? <RetireDialog industry={industry} onClose={close} /> : null}
      {open === 'priority' ? <PriorityDialog industry={industry} onClose={close} /> : null}
    </>
  );
}

function ReviewDialog({ industry: i, decision, onClose }: { industry: SystemIndustryDetail; decision: 'approved' | 'rejected'; onClose: () => void }) {
  const t = useTranslations('admin.industryActions.review');
  const locale = useLocale();
  const fetcher = useHubFetcher();
  const name = industryName(i, locale);
  return (
    <ReasonDialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={t(`${decision}.title`, { name })}
      description={t(`${decision}.description`)}
      confirmLabel={t(`${decision}.confirm`)}
      danger={decision === 'rejected'}
      invalidate={STALE}
      submit={(confirmation) => reviewSystemIndustry(fetcher, i.id, { decision, ...confirmation })}
      onDone={() => toast(t(`${decision}.done`, { name }))}
    />
  );
}

function PriorityDialog({ industry: i, onClose }: { industry: SystemIndustryDetail; onClose: () => void }) {
  const t = useTranslations('admin.industryActions.priority');
  const locale = useLocale();
  const fetcher = useHubFetcher();
  const name = industryName(i, locale);
  const next = !i.priority;
  const mode = next ? 'on' : 'off';
  return (
    <ReasonDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t(`${mode}.title`, { name })}
      description={t(`${mode}.description`)}
      confirmLabel={t(`${mode}.confirm`)}
      invalidate={STALE}
      submit={(confirmation) => setSystemIndustryPriority(fetcher, i.id, { priority: next, ...confirmation })}
      onDone={() => toast(t(`${mode}.done`, { name }))}
    />
  );
}

/** No move: the workspaces keep reading the retired industry. */
const STAY = '';

function RetireDialog({ industry: i, onClose }: { industry: SystemIndustryDetail; onClose: () => void }) {
  const t = useTranslations('admin.industryActions.retire');
  const locale = useLocale();
  const format = useFormatter();
  const fetcher = useHubFetcher();
  const [moveTo, setMoveTo] = useState(STAY);
  const workspaces = useIndustryWorkspaceCount(i.id, true);
  const targets = useIndustryOptions().filter((option) => option.value !== i.id);
  const name = industryName(i, locale);
  const count = workspaces === undefined ? '…' : formatCount(format, workspaces);

  return (
    <ReasonDialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={t('title', { name })}
      description={t(moveTo === STAY ? 'descriptionStay' : 'descriptionMove', { count, total: workspaces ?? 0 })}
      confirmLabel={t('confirm')}
      danger
      irreversible
      confirmDisabled={workspaces === undefined}
      invalidate={STALE}
      submit={(confirmation) => retireSystemIndustry(fetcher, i.id, { ...(moveTo === STAY ? {} : { moveTo: IndustryId.parse(moveTo) }), ...confirmation })}
      onDone={(retired) => toast(t('done', { name, moved: retired.moved }))}
    >
      <FormField label={t('moveTo')} description={t('moveToHint')}>
        {(control) => (
          <OptionSelect
            id={control.id}
            aria-describedby={control['aria-describedby']}
            value={moveTo}
            onValueChange={setMoveTo}
            options={[{ value: STAY, label: t('stay') }, ...targets]}
          />
        )}
      </FormField>
    </ReasonDialog>
  );
}
