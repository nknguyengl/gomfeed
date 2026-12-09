'use client';

import { CHANNELS, type Channel, SourceParams, type SystemIndustrySource } from '@gomfeed/contracts';
import { PlusIcon, RefreshCwIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';

import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useHubFetcher } from '@/data/data-source-context';
import { addSystemIndustrySource, removeSystemIndustrySource, setSystemIndustrySource, syncSystemIndustrySources } from '@/data/hub/system/industries';
import { systemKey } from '@/data/queries';
import { formatCount } from '@/lib/format';

import { ReasonDialog } from '../shared/reason-dialog';
import { SourceParamsText } from '../source-params';
import { useIndustryWorkspaceCount } from './industry-actions';

const NOTE_MAX = 200;

/** The parameters typed one `key=value` a line; null when a line is not one, or the contract refuses them. */
export function parseParamLines(text: string): SourceParams | null {
  const params: Record<string, string> = {};
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const at = line.indexOf('=');
    if (at <= 0) return null;
    params[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  const parsed = SourceParams.safeParse(params);
  return parsed.success ? parsed.data : null;
}

/** Adds a source to the industry's catalog; subscribed workspaces get its posts by delivery. */
export function AddIndustrySourceButton({ industryId }: { industryId: string }) {
  const t = useTranslations('admin.sourceActions.add');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>
        <PlusIcon data-icon="inline-start" aria-hidden />
        {t('open')}
      </Button>
      {open ? <AddSourceDialog industryId={industryId} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function AddSourceDialog({ industryId, onClose }: { industryId: string; onClose: () => void }) {
  const t = useTranslations('admin.sourceActions.add');
  const fetcher = useHubFetcher();
  const [channel, setChannel] = useState<Channel>('facebook');
  const [action, setAction] = useState('');
  const [paramText, setParamText] = useState('');
  const [note, setNote] = useState('');
  const params = parseParamLines(paramText);
  const actionOk = /^[a-z][a-z.-]{0,31}$/.test(action.trim());

  return (
    <ReasonDialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={t('title')}
      description={t('description')}
      confirmLabel={t('confirm')}
      confirmDisabled={!actionOk || params === null}
      invalidate={[systemKey('industries', industryId, 'sources')]}
      submit={(confirmation) =>
        addSystemIndustrySource(fetcher, industryId, { channel, action: action.trim(), params: params ?? {}, ...(note.trim() ? { note: note.trim() } : {}), ...confirmation })
      }
      onDone={() => toast(t('done'))}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label={t('channel')}>
          {(control) => (
            <OptionSelect
              id={control.id}
              aria-describedby={control['aria-describedby']}
              value={channel}
              onValueChange={setChannel}
              options={CHANNELS.map((value) => ({ value, label: value }))}
            />
          )}
        </FormField>
        <FormField label={t('action')} description={t('actionHint')}>
          {(control) => <Input {...control} maxLength={32} spellCheck={false} value={action} onChange={(e) => setAction(e.target.value)} />}
        </FormField>
      </div>
      <FormField label={t('params')} description={t('paramsHint')} error={params === null ? t('paramsInvalid') : undefined}>
        {(control) => <Textarea {...control} rows={3} spellCheck={false} className="font-mono" value={paramText} onChange={(e) => setParamText(e.target.value)} />}
      </FormField>
      <FormField label={t('note')}>
        {(control) => <Input {...control} maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} />}
      </FormField>
    </ReasonDialog>
  );
}

/**
 * Counts the workspaces the catalog serves through their subscription. Catalog changes reach them
 * by delivery, so nothing is written to a workspace.
 */
export function SyncIndustrySourcesButton({ industryId }: { industryId: string }) {
  const t = useTranslations('admin.sourceActions.sync');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        <RefreshCwIcon data-icon="inline-start" aria-hidden />
        {t('open')}
      </Button>
      {open ? <SyncDialog industryId={industryId} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function SyncDialog({ industryId, onClose }: { industryId: string; onClose: () => void }) {
  const t = useTranslations('admin.sourceActions.sync');
  const format = useFormatter();
  const fetcher = useHubFetcher();
  const workspaces = useIndustryWorkspaceCount(industryId, true);
  return (
    <ReasonDialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={t('title')}
      description={t('description', { count: workspaces === undefined ? '…' : formatCount(format, workspaces), total: workspaces ?? 0 })}
      confirmLabel={t('confirm')}
      confirmDisabled={workspaces === undefined}
      invalidate={[systemKey('industries', industryId, 'sources')]}
      submit={(confirmation) => syncSystemIndustrySources(fetcher, industryId, confirmation)}
      onDone={(synced) => toast(t('done', { workspaces: synced.workspaces }))}
    />
  );
}

type RowAction = 'toggle' | 'remove';

/** Turns one catalog source on or off, or removes it. */
export function IndustrySourceRowActions({ source }: { source: SystemIndustrySource }) {
  const t = useTranslations('admin.sourceActions');
  const fetcher = useHubFetcher();
  const [open, setOpen] = useState<RowAction | null>(null);
  const stale = [systemKey('industries', source.industryId, 'sources')];
  const summary = <SourceSummary source={source} />;
  return (
    <span className="flex items-center gap-1">
      <Button type="button" size="sm" variant="ghost" onClick={() => setOpen('toggle')}>
        {source.enabled ? t('toggle.off') : t('toggle.on')}
      </Button>
      <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => setOpen('remove')}>
        {t('remove.open')}
      </Button>
      <ReasonDialog
        open={open === 'toggle'}
        onOpenChange={(next) => !next && setOpen(null)}
        title={source.enabled ? t('toggle.offTitle') : t('toggle.onTitle')}
        description={summary}
        confirmLabel={source.enabled ? t('toggle.off') : t('toggle.on')}
        invalidate={stale}
        submit={(confirmation) => setSystemIndustrySource(fetcher, source.id, { enabled: !source.enabled, ...confirmation })}
        onDone={(updated) => toast(updated.enabled ? t('toggle.doneOn') : t('toggle.doneOff'))}
      />
      <ReasonDialog
        open={open === 'remove'}
        onOpenChange={(next) => !next && setOpen(null)}
        title={t('remove.title')}
        description={summary}
        confirmLabel={t('remove.confirm')}
        danger
        irreversible
        invalidate={stale}
        submit={(confirmation) => removeSystemIndustrySource(fetcher, source.id, confirmation)}
        onDone={() => toast(t('remove.done'))}
      />
    </span>
  );
}

function SourceSummary({ source }: { source: SystemIndustrySource }) {
  const t = useTranslations('admin.sourceActions');
  return (
    <span className="flex flex-col gap-1">
      <span>
        {source.channel} · {source.action}
      </span>
      <SourceParamsText params={source.params} />
      <span className="text-muted-foreground">{t('syncNote')}</span>
    </span>
  );
}
