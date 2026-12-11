'use client';

import { type OutreachSettings, type OutreachSettingsInput, type SocialAccount, WRITE_PLATFORMS } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TriangleAlertIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';

import { ErrorAlert, FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { QueryState } from '@/components/app/query-state';
import { Alert, AlertDescription } from '@/components/reui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { FieldError, FieldSet } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { useHubFetcher } from '@/data/data-source-context';
import { saveOutreachSettings } from '@/data/hub/settings';
import { accountsQuery, meQuery, membersQuery, outreachSettingsQuery } from '@/data/queries';
import { formatHour, HOURS, wrapsMidnight } from '@/features/accounts/read-limits';
import { useDescribeError } from '@/lib/describe-error';
import { formatDateTime } from '@/lib/format';
import { useFormErrorMap } from '@/lib/form-errors';
import { useCan } from '@/lib/permissions';

import { type OutreachSettingsDraft, outreachSettingsDraftOf, type OutreachSettingsErrors, type OutreachSettingsIssue, parseOutreachSettings, sameOutreachSettingsDraft } from './outreach-settings-draft';

const HOUR_OPTIONS = HOURS.map((h) => ({ value: String(h), label: formatHour(h) }));

/**
 * When comments may be posted and whether the hub approves good leads on its own. Turning
 * auto-post on needs the ToS risk accepted once; read only without `lead:configure`.
 */
export function OutreachSettingsForm({ ws }: { ws: string }) {
  const t = useTranslations('settings.outreach');
  const fetcher = useHubFetcher();
  const settings = useQuery(outreachSettingsQuery(fetcher, ws));
  const accounts = useQuery(accountsQuery(fetcher, ws));
  return (
    <QueryState query={settings} errorTitle={t('loadFailed')}>
      {(saved) => (
        <QueryState query={accounts} errorTitle={t('loadFailed')}>
          {(list) => <OutreachSettingsFields ws={ws} settings={saved} accounts={list.items} />}
        </QueryState>
      )}
    </QueryState>
  );
}

function useIssueText() {
  const t = useTranslations('settings.outreach.errors');
  return (issue: OutreachSettingsIssue | undefined) => (!issue ? undefined : issue.code === 'schema' ? issue.message : t(issue.code));
}

/** Who accepted the ToS risk, as the members list knows them. */
function useAcceptedBy(ws: string, memberId: string | null): string {
  const t = useTranslations('settings.outreach');
  const fetcher = useHubFetcher();
  const members = useQuery(membersQuery(fetcher, ws)).data?.members;
  const myUserId = useQuery(meQuery(fetcher)).data?.user.id;
  if (!memberId) return t('aMember');
  const member = members?.find((m) => m.id === memberId);
  if (!member) return members ? t('formerMember') : t('aMember');
  return member.userId === myUserId ? t('you') : member.user.name || member.user.email;
}

function HourSelect({ label, value, onChange }: { label: string; value: number; onChange: (h: number) => void }) {
  return (
    <FormField label={label} className="w-32">
      {(control) => <OptionSelect id={control.id} className="w-full" value={String(value)} onValueChange={(v) => onChange(Number(v))} options={HOUR_OPTIONS} />}
    </FormField>
  );
}

function OutreachSettingsFields({ ws, settings, accounts }: { ws: string; settings: OutreachSettings; accounts: readonly SocialAccount[] }) {
  const t = useTranslations('settings.outreach');
  const format = useFormatter();
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const errorMap = useFormErrorMap();
  const issueText = useIssueText();
  const canEdit = useCan('lead:configure');
  const acceptedBy = useAcceptedBy(ws, settings.tosAcceptedBy);
  const [draft, setDraft] = useState<OutreachSettingsDraft>(() => outreachSettingsDraftOf(settings, accounts));
  const [errors, setErrors] = useState<OutreachSettingsErrors>({});

  const save = useMutation({
    mutationFn: ({ ws, input }: { ws: string; input: OutreachSettingsInput }) => saveOutreachSettings(fetcher, ws, input),
    onSuccess: (updated, { ws }) => {
      qc.setQueryData(outreachSettingsQuery(fetcher, ws).queryKey, updated);
      setDraft(outreachSettingsDraftOf(updated, accounts));
      toast(t('saved'));
    },
  });

  const tosAccepted = settings.tosAcceptedAt !== null;
  const mayEnable = canEdit && (tosAccepted || draft.acceptTos);
  const edit = (patch: Partial<OutreachSettingsDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const submit = () => {
    const checked = parseOutreachSettings(draft, tosAccepted, errorMap);
    setErrors(checked.ok ? {} : checked.errors);
    if (checked.ok) save.mutate({ ws, input: checked.value });
  };
  // A TikTok account reads only: auto-post never offers it.
  const platforms = WRITE_PLATFORMS.filter((p) => accounts.some((a) => a.platform === p));

  return (
    <Card>
      <CardContent>
        <form
          className="flex flex-col gap-5"
          aria-label={t('formLabel')}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {save.error ? <ErrorAlert error={save.error} /> : null}
          <FieldSet disabled={!canEdit} className="min-w-0 gap-5">
            <div role="group" aria-label={t('hoursLabel')} className="flex flex-col gap-2">
              <span className="text-sm font-medium">{t('hours')}</span>
              <div className="flex flex-wrap items-start gap-3">
                <HourSelect label={t('from')} value={draft.start} onChange={(start) => edit({ start })} />
                <HourSelect label={t('until')} value={draft.end} onChange={(end) => edit({ end })} />
              </div>
              {errors.activeHours ? <FieldError>{issueText(errors.activeHours)}</FieldError> : null}
              {wrapsMidnight([draft.start, draft.end]) ? (
                <span className="text-muted-foreground text-xs">{t('pastMidnight', { start: formatHour(draft.start), end: formatHour(draft.end) })}</span>
              ) : null}
              <span className="text-muted-foreground text-xs">{t('hoursHint')}</span>
            </div>
            <Separator />
            <h2 className="text-h2 font-semibold tracking-tight">{t('autoPost')}</h2>
            {tosAccepted && settings.tosAcceptedAt ? (
              <span className="text-muted-foreground text-xs" data-testid="tos-accepted">
                {t('tosAccepted', { who: acceptedBy, at: formatDateTime(format, settings.tosAcceptedAt) })}
              </span>
            ) : (
              <Alert variant="warning" role="note">
                <TriangleAlertIcon aria-hidden />
                <AlertDescription className="flex flex-col gap-3">
                  <span>{t('tosWarning')}</span>
                  <Label className="text-foreground">
                    <Checkbox
                      checked={draft.acceptTos}
                      disabled={!canEdit}
                      onCheckedChange={(on) => edit({ acceptTos: on, autoPost: on ? draft.autoPost : false })}
                    />
                    {t('acceptTos')}
                  </Label>
                </AlertDescription>
              </Alert>
            )}
            <div className="flex flex-col gap-1.5">
              <Label>
                <Checkbox checked={draft.autoPost} disabled={!mayEnable} onCheckedChange={(on) => edit({ autoPost: on })} />
                {t('autoPostToggle')}
              </Label>
              {errors.autoPost ? <FieldError>{issueText(errors.autoPost)}</FieldError> : null}
            </div>
            <FormField label={t('threshold')} error={issueText(errors.threshold)} description={t('thresholdHint')}>
              {(control) => (
                <Input {...control} type="number" inputMode="decimal" min={0} max={1} step={0.05} value={draft.threshold} onChange={(e) => edit({ threshold: e.target.value })} className="w-36" />
              )}
            </FormField>
            {platforms.length === 0 ? (
              <span className="text-muted-foreground text-xs">{t('noAccounts')}</span>
            ) : (
              <div className="flex flex-col gap-2" role="group" aria-label={t('accountsLabel')}>
                <span className="text-muted-foreground text-xs">{t('accountsHint')}</span>
                {platforms.map((p) => (
                  <div key={p} className="flex max-w-md items-center justify-between gap-3">
                    <span className="text-sm">{p}</span>
                    <OptionSelect
                      aria-label={t('accountFor', { platform: p })}
                      className="w-60"
                      value={draft.accounts[p] ?? ''}
                      disabled={!canEdit}
                      onValueChange={(v) => edit({ accounts: { ...draft.accounts, [p]: v } })}
                      options={[
                        { value: '', label: t('none') },
                        ...accounts.filter((a) => a.platform === p).map((a) => ({ value: a.id, label: a.label ? `${a.handle} — ${a.label}` : a.handle })),
                      ]}
                    />
                  </div>
                ))}
              </div>
            )}
          </FieldSet>
          <span className="text-muted-foreground text-xs">
            {settings.updatedAt ? t('lastSaved', { at: formatDateTime(format, settings.updatedAt) }) : t('neverSaved')}
          </span>
          {canEdit ? (
            <div>
              <Button type="submit" disabled={sameOutreachSettingsDraft(draft, outreachSettingsDraftOf(settings, accounts))} loading={save.isPending}>
                {t('save')}
              </Button>
            </div>
          ) : (
            <span className="text-muted-foreground text-xs">{t('readOnly')}</span>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
