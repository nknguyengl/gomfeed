'use client';

import { FeedSource, type FeedSourceName, type SocialAccount, type SocialPlatform, TestReadInput } from '@gomfeed/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleCheckIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';

import { ErrorAlert, FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { Alert, AlertDescription } from '@/components/reui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldGroup } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useHubFetcher } from '@/data/data-source-context';
import { testReadAccount } from '@/data/hub/accounts';
import { wsKey } from '@/data/queries';
import { useDescribeError } from '@/lib/describe-error';

/** Every feed the agent can read, the platform it belongs to (the hub refuses a mismatch) and its label key. */
const FEEDS = {
  'facebook.group': { platform: 'facebook', label: 'facebookGroup' },
  'facebook.feed': { platform: 'facebook', label: 'facebookFeed' },
  'threads.feed': { platform: 'threads', label: 'threadsFeed' },
  'reddit.feed': { platform: 'reddit', label: 'redditFeed' },
  'instagram.explore': { platform: 'instagram', label: 'instagramExplore' },
  'x.feed': { platform: 'x', label: 'xFeed' },
  'tiktok.search': { platform: 'tiktok', label: 'tiktokSearch' },
} as const satisfies Record<FeedSourceName, { platform: SocialPlatform; label: string }>;

type Timeline = 'for-you' | 'following';

export function feedsOf(platform: SocialPlatform): FeedSourceName[] {
  return (Object.keys(FEEDS) as FeedSourceName[]).filter((name) => FEEDS[name].platform === platform);
}

const ROWS_DEFAULT = '20';

export interface TestReadDialogProps {
  ws: string;
  account: SocialAccount;
  onClose: () => void;
}

/** Queues one `read.feed` on the account's profile; the job then shows in the agents' job table. */
export function TestReadDialog({ ws, account, onClose }: TestReadDialogProps) {
  const t = useTranslations('accounts.testRead');
  const tc = useTranslations('common');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const feeds = feedsOf(account.platform);
  const [source, setSource] = useState<FeedSourceName | undefined>(feeds[0]);
  const [group, setGroup] = useState('');
  const [query, setQuery] = useState('');
  const [timeline, setTimeline] = useState<Timeline>('for-you');
  const [rows, setRows] = useState(ROWS_DEFAULT);
  const testRead = useMutation({
    mutationFn: (input: TestReadInput) => testReadAccount(fetcher, ws, account.id, input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: wsKey(ws, 'agent-jobs') }, { cancelRefetch: false }),
  });

  const feed = FeedSource.safeParse(
    source === 'facebook.group'
      ? { source, group: group.trim() }
      : source === 'x.feed'
        ? { source, type: timeline }
        : source === 'tiktok.search'
          ? { source, q: query.trim() }
          : { source },
  );
  const limit = /^\d+$/.test(rows.trim()) ? Number(rows) : Number.NaN;
  const input = feed.success ? TestReadInput.safeParse({ feed: feed.data, limit }) : null;
  const jobId = testRead.data?.jobId;
  const groupInvalid = source === 'facebook.group' && group !== '' && !feed.success;
  const queryInvalid = source === 'tiktok.search' && query !== '' && !feed.success;
  const rowsInvalid = feed.success && input !== null && !input.success;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (input?.success && jobId === undefined && !testRead.isPending) testRead.mutate(input.data);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !testRead.isPending) onClose();
      }}
    >
      <DialogContent showCloseButton={false}>
        <form noValidate onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t('title', { handle: account.handle })}</DialogTitle>
            <DialogDescription>{t('description')}</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            {account.assignment ? null : <p className="text-muted-foreground text-xs">{t('unassigned')}</p>}
            <FormField label={t('feed')}>
              {(control) => (
                <OptionSelect
                  id={control.id}
                  className="w-full"
                  value={source ?? ''}
                  disabled={jobId !== undefined}
                  onValueChange={(value) => setSource(feeds.find((name) => name === value))}
                  options={feeds.map((name) => ({ value: name, label: t(`feeds.${FEEDS[name].label}`) }))}
                />
              )}
            </FormField>
            {source === 'facebook.group' ? (
              <FormField label={t('group')}>
                {(control) => (
                  <Input {...control} aria-invalid={groupInvalid ? true : undefined} value={group} autoComplete="off" disabled={jobId !== undefined} onChange={(e) => setGroup(e.target.value)} />
                )}
              </FormField>
            ) : null}
            {source === 'tiktok.search' ? (
              <FormField label={t('query')}>
                {(control) => (
                  <Input {...control} aria-invalid={queryInvalid ? true : undefined} value={query} autoComplete="off" disabled={jobId !== undefined} onChange={(e) => setQuery(e.target.value)} />
                )}
              </FormField>
            ) : null}
            {source === 'x.feed' ? (
              <FormField label={t('timeline')}>
                {(control) => (
                  <OptionSelect<Timeline>
                    id={control.id}
                    className="w-full"
                    value={timeline}
                    disabled={jobId !== undefined}
                    onValueChange={setTimeline}
                    options={[
                      { value: 'for-you', label: t('forYou') },
                      { value: 'following', label: t('following') },
                    ]}
                  />
                )}
              </FormField>
            ) : null}
            <FormField label={t('rows')} className="max-w-28">
              {(control) => (
                <Input {...control} aria-invalid={rowsInvalid ? true : undefined} inputMode="numeric" value={rows} disabled={jobId !== undefined} onChange={(e) => setRows(e.target.value)} />
              )}
            </FormField>
            {testRead.error ? <ErrorAlert error={testRead.error} /> : null}
            {jobId ? (
              <Alert variant="success" role="status">
                <CircleCheckIcon aria-hidden />
                <AlertDescription className="text-foreground block">
                  {t.rich('queued', { id: jobId.slice(0, 8), code: (chunks) => <code className="font-mono text-xs">{chunks}</code> })}{' '}
                  <Link href={`/w/${ws}/agents`} className="font-medium underline-offset-4 hover:underline">
                    {t('follow')}
                  </Link>
                </AlertDescription>
              </Alert>
            ) : null}
          </FieldGroup>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" disabled={testRead.isPending} />}>{jobId ? t('done') : tc('cancel')}</DialogClose>
            {jobId ? null : (
              <Button type="submit" disabled={!input?.success} loading={testRead.isPending}>
                {t('submit')}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
