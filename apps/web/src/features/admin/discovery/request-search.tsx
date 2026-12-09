'use client';

import { IndustryId } from '@gomfeed/contracts';
import { SearchIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';

import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { useHubFetcher } from '@/data/data-source-context';
import { requestGroupSearch, runGroupSearch } from '@/data/hub/system/discovery';
import { systemKey } from '@/data/queries';
import { formatDateTime } from '@/lib/format';

import { useIndustryOptions } from '../industry-options';
import { ReasonDialog } from '../shared/reason-dialog';

/** No industry picked yet. */
const NONE = '';

/**
 * Asks the group finder to search one industry a workspace uses or that is priority: on its next
 * run, within its weekly budget, or, with *Chạy ngay* ticked, right now and outside that budget. The
 * hub's refusals (an industry it does not search, a run in progress, every engine blocking it) show
 * in the dialog. Starts on `industryId`, the screen's filter or the industry shown.
 */
export function RequestSearchButton({ industryId }: { industryId: string | undefined }) {
  const t = useTranslations('admin.discovery.request');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        <SearchIcon data-icon="inline-start" aria-hidden />
        {t('open')}
      </Button>
      {open ? <SearchDialog initial={industryId ?? NONE} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function SearchDialog({ initial, onClose }: { initial: string; onClose: () => void }) {
  const t = useTranslations('admin.discovery.request');
  const format = useFormatter();
  const fetcher = useHubFetcher();
  const options = useIndustryOptions({ searchable: true });
  const [industryId, setIndustryId] = useState(initial);
  const [now, setNow] = useState(false);
  const picked = options.some((option) => option.value === industryId);

  return (
    <ReasonDialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={t('title')}
      description={t('description')}
      confirmLabel={now ? t('confirmNow') : t('confirm')}
      confirmDisabled={!picked}
      invalidate={[systemKey('group-discovery')]}
      submit={async (confirmation) => {
        const body = { industryId: IndustryId.parse(industryId), ...confirmation };
        if (now) {
          const started = await runGroupSearch(fetcher, body);
          return { now, industry: started.industry, at: started.startedAt };
        }
        const requested = await requestGroupSearch(fetcher, body);
        return { now, industry: requested.industry, at: requested.requestedAt };
      }}
      onDone={(done) => toast(t(done.now ? 'doneNow' : 'done', { industry: done.industry, time: formatDateTime(format, done.at) }))}
    >
      <FormField label={t('industry')}>
        {(control) => (
          <OptionSelect
            id={control.id}
            aria-describedby={control['aria-describedby']}
            value={picked ? industryId : NONE}
            onValueChange={setIndustryId}
            options={[{ value: NONE, label: t('pick') }, ...options]}
          />
        )}
      </FormField>
      <div className="flex flex-col gap-1">
        <Label>
          <Checkbox checked={now} onCheckedChange={(on) => setNow(on === true)} />
          {t('now')}
        </Label>
        <p className="text-muted-foreground text-xs">{t('nowHint')}</p>
      </div>
    </ReasonDialog>
  );
}
