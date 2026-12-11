'use client';

import { EXCLUDE_KEYWORD_MIN_WORDS, type Industry, LEAD_LANGUAGES, type LeadSettings, type LeadSettingsInput, type Source } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';

import { ErrorAlert, FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { QueryState } from '@/components/app/query-state';
import { TagInput } from '@/components/app/tag-input';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { FieldError, FieldSet } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useHubFetcher } from '@/data/data-source-context';
import { saveLeadSettings } from '@/data/hub/topics';
import { itemListsKey, leadExclusionsQuery, leadSettingsQuery, sourcesQuery } from '@/data/queries';
import { useWorkspaceMembers } from '@/features/leads/lead-members';
import { useDescribeError } from '@/lib/describe-error';
import { formatDateTime } from '@/lib/format';
import { useFormErrorMap } from '@/lib/form-errors';
import { useCan } from '@/lib/permissions';
import { useSourceName } from '@/lib/source-display';

import { IndustryPicker } from './industry-picker';
import { type LeadSettingsDraft, leadSettingsDraftOf, type LeadSettingsErrors, type LeadSettingsIssue, parseLeadSettings, sameLeadSettingsDraft } from './lead-settings-draft';

/**
 * What makes an item a lead and how leads are scored, drafted and handed out. Read only without
 * `lead:configure`.
 */
export function LeadSettingsForm({ ws }: { ws: string }) {
  const t = useTranslations('settings.topics');
  const fetcher = useHubFetcher();
  const settings = useQuery(leadSettingsQuery(fetcher, ws));
  const sources = useQuery(sourcesQuery(fetcher, ws));
  return (
    <QueryState query={settings} errorTitle={t('loadFailed')}>
      {(saved) => (
        <QueryState query={sources} errorTitle={t('loadFailed')}>
          {(list) => <LeadSettingsFields ws={ws} settings={saved} sources={list.items} />}
        </QueryState>
      )}
    </QueryState>
  );
}

function useIssueText() {
  const t = useTranslations('settings.topics.errors');
  return (issue: LeadSettingsIssue | undefined): string | undefined => {
    if (!issue) return undefined;
    if (issue.code === 'schema') return issue.message;
    if (issue.code === 'entry') return t(issue.entry, { n: issue.index + 1, message: issue.message });
    return t(issue.code);
  };
}

function LeadSettingsFields({ ws, settings, sources }: { ws: string; settings: LeadSettings; sources: readonly Source[] }) {
  const t = useTranslations('settings.topics');
  const tForms = useTranslations('forms');
  const format = useFormatter();
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const errorMap = useFormErrorMap();
  const issueText = useIssueText();
  const sourceName = useSourceName();
  const canEdit = useCan('lead:configure');
  const members = useWorkspaceMembers(ws);
  // Starts from the saved settings; a successful save replaces it with what the hub stored.
  const [draft, setDraft] = useState<LeadSettingsDraft>(() => leadSettingsDraftOf(settings));
  const [errors, setErrors] = useState<LeadSettingsErrors>({});

  const save = useMutation({
    mutationFn: ({ ws, input }: { ws: string; input: LeadSettingsInput }) => saveLeadSettings(fetcher, ws, input),
    onSuccess: (updated, { ws }) => {
      // Posts carry whether they match the industry, so a new industry makes every list stale.
      if (updated.industryId !== settings.industryId) void qc.invalidateQueries({ queryKey: itemListsKey(ws) });
      qc.setQueryData(leadSettingsQuery(fetcher, ws).queryKey, updated);
      // The counts are of the saved exclude keywords, which this save may have changed.
      void qc.invalidateQueries({ queryKey: leadExclusionsQuery(fetcher, ws).queryKey });
      setDraft(leadSettingsDraftOf(updated));
      toast(t('saved'));
    },
  });

  const edit = (patch: Partial<LeadSettingsDraft>) => setDraft((d) => ({ ...d, ...patch }));

  // A catalog industry picked but not saved yet; shown until the draft names another one.
  const [picked, setPicked] = useState<Industry | null>(null);
  const industry = [picked, settings.industry].find((candidate) => candidate && candidate.id === draft.industryId) ?? null;

  /**
   * The industry's defaults fill the keywords, exclude keywords and services only where the draft
   * has none; back on the saved industry, the saved exclude keywords come back instead.
   */
  const pickIndustry = (chosen: Industry) => {
    setPicked(chosen);
    setDraft((d) => ({
      ...d,
      industryId: chosen.id,
      keywords: d.keywords.length > 0 ? d.keywords : [...chosen.defaultKeywords],
      excludeKeywords:
        d.excludeKeywords.length > 0
          ? d.excludeKeywords
          : chosen.id === settings.industryId && settings.excludeKeywords.length > 0
            ? [...settings.excludeKeywords]
            : [...chosen.defaultExcludeKeywords],
      services: d.services.length > 0 ? d.services : [...chosen.defaultServiceProfile.services],
    }));
  };

  /** The hub stored the new industry with the settings; keep what else the draft has unsaved. */
  const industryCreated = (updated: LeadSettings) => {
    qc.setQueryData(leadSettingsQuery(fetcher, ws).queryKey, updated);
    const stored = leadSettingsDraftOf(updated);
    setPicked(updated.industry);
    setDraft((d) => ({
      ...d,
      industryId: updated.industryId,
      keywords: d.keywords.length > 0 ? d.keywords : stored.keywords,
      excludeKeywords: d.excludeKeywords.length > 0 ? d.excludeKeywords : stored.excludeKeywords,
      services: d.services.length > 0 ? d.services : stored.services,
    }));
  };

  const submit = () => {
    const checked = parseLeadSettings(draft, new Set(sources.map((source) => source.id)), errorMap);
    setErrors(checked.ok ? {} : checked.errors);
    if (checked.ok) save.mutate({ ws, input: checked.value });
  };

  const tagLabels = (kind: 'keywords' | 'excludeKeywords' | 'services') => ({
    list: t(kind),
    add: t(`${kind}Add`),
    addButton: t('addTag'),
    remove: (value: string) => t('removeTag', { value }),
    none: t(`${kind}None`),
  });

  const memberOptions = members.options.map((member) => ({ value: member.id, label: member.name }));

  return (
    <Card>
      <CardContent>
        <form
          className="flex flex-col gap-6"
          aria-label={t('formLabel')}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {save.error ? <ErrorAlert error={save.error} /> : null}
          <IndustryPicker
            ws={ws}
            current={industry}
            canEdit={canEdit}
            initialDescription={settings.serviceProfile.services.join(', ')}
            onPick={pickIndustry}
            onCreated={industryCreated}
          />
          <FieldSet disabled={!canEdit} className="min-w-0 gap-6">
            <FormField label={t('keywords')} error={issueText(errors.keywords)} description={t('keywordsHint')}>
              {(control) => (
                <TagInput
                  control={control}
                  values={draft.keywords}
                  onChange={(keywords) => edit({ keywords })}
                  labels={tagLabels('keywords')}
                  max={50}
                  maxLength={60}
                  minLength={2}
                  separators={/[\n,]/}
                  disabled={!canEdit}
                />
              )}
            </FormField>
            <FormField label={t('excludeKeywords')} error={issueText(errors.excludeKeywords)} description={t('excludeKeywordsHint')}>
              {(control) => (
                <div className="flex min-w-0 flex-col gap-2">
                  <TagInput
                    control={control}
                    values={draft.excludeKeywords}
                    onChange={(excludeKeywords) => edit({ excludeKeywords })}
                    labels={{ ...tagLabels('excludeKeywords'), tooFewWords: tForms('excludeTooFewWords', { count: EXCLUDE_KEYWORD_MIN_WORDS }) }}
                    max={50}
                    maxLength={60}
                    minLength={2}
                    minWords={EXCLUDE_KEYWORD_MIN_WORDS}
                    separators={/[\n,]/}
                    disabled={!canEdit}
                  />
                  {canEdit ? <ExclusionCounts ws={ws} edited={!sameTags(draft.excludeKeywords, settings.excludeKeywords)} /> : null}
                </div>
              )}
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label={t('minScore')} error={issueText(errors.minScore)} description={t('minScoreHint')}>
                {(control) => (
                  <Input {...control} type="number" inputMode="decimal" min={0} max={1} step={0.05} value={draft.minScore} onChange={(e) => edit({ minScore: e.target.value })} />
                )}
              </FormField>
              <FormField label={t('staleAfterHours')} error={issueText(errors.staleAfterHours)} description={t('staleAfterHoursHint')}>
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={720}
                    step={1}
                    value={draft.staleAfterHours}
                    onChange={(e) => edit({ staleAfterHours: e.target.value })}
                  />
                )}
              </FormField>
            </div>
            <FormField label={t('language')} description={t('languageHint')}>
              {(control) => (
                <OptionSelect
                  id={control.id}
                  aria-describedby={control['aria-describedby']}
                  className="w-56"
                  value={draft.language}
                  disabled={!canEdit}
                  options={LEAD_LANGUAGES.map((language) => ({ value: language, label: t(`languages.${language}`) }))}
                  onValueChange={(language) => edit({ language })}
                />
              )}
            </FormField>
            <h2 className="text-h2 font-semibold tracking-tight">{t('serviceProfile')}</h2>
            <FormField label={t('services')} error={issueText(errors.services)} description={t('servicesHint')}>
              {(control) => (
                <TagInput
                  control={control}
                  values={draft.services}
                  onChange={(services) => edit({ services })}
                  labels={tagLabels('services')}
                  max={20}
                  maxLength={100}
                  disabled={!canEdit}
                />
              )}
            </FormField>
            <FormField label={t('area')} error={issueText(errors.area)} description={t('areaHint')}>
              {(control) => <Input {...control} maxLength={120} value={draft.area} onChange={(e) => edit({ area: e.target.value })} />}
            </FormField>
            <FormField label={t('tone')} error={issueText(errors.tone)}>
              {(control) => <Textarea {...control} rows={2} value={draft.tone} onChange={(e) => edit({ tone: e.target.value })} />}
            </FormField>
            <FormField label={t('notes')} error={issueText(errors.notes)} description={t('notesHint')}>
              {(control) => <Textarea {...control} rows={3} value={draft.notes} onChange={(e) => edit({ notes: e.target.value })} />}
            </FormField>
            <h2 className="text-h2 font-semibold tracking-tight">{t('assignment')}</h2>
            {sources.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t('noSources')}</p>
            ) : (
              <div className="flex flex-col gap-3" role="group" aria-label={t('rulesLabel')}>
                <p className="text-muted-foreground text-sm">{t('assignmentHint')}</p>
                {sources.map((source) => {
                  const name = sourceName(source);
                  const memberId = draft.rules[source.id] ?? '';
                  // A rule may still name someone who left; it stays visible until changed.
                  const known = memberId === '' || members.options.some((member) => member.id === memberId);
                  const extra = known ? [] : [{ value: memberId, label: members.loaded ? t('formerMember') : '…' }];
                  return (
                    <div key={source.id} className="flex flex-wrap items-center justify-between gap-3">
                      <span className="text-sm">{name}</span>
                      <OptionSelect
                        aria-label={t('assigneeFor', { source: name })}
                        className="w-56"
                        value={memberId}
                        disabled={!canEdit}
                        options={[{ value: '', label: t('sharedPool') }, ...memberOptions, ...extra]}
                        onValueChange={(value) => edit({ rules: { ...draft.rules, [source.id]: value } })}
                      />
                    </div>
                  );
                })}
                {errors.rules ? <FieldError>{issueText(errors.rules)}</FieldError> : null}
              </div>
            )}
          </FieldSet>
          <span className="text-muted-foreground text-xs">
            {settings.updatedAt ? t('lastSaved', { at: formatDateTime(format, settings.updatedAt) }) : t('neverSaved')}
          </span>
          {canEdit ? (
            <div>
              <Button type="submit" disabled={sameLeadSettingsDraft(draft, leadSettingsDraftOf(settings))} loading={save.isPending}>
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

const sameTags = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value, i) => value.trim() === b[i]);

/**
 * How many recent posts each saved exclude keyword keeps out, most first; only the words that kept
 * one out. The counts are of the saved list, so an edited one says they follow the save. A failed
 * load says so in a line and leaves the form alone.
 */
function ExclusionCounts({ ws, edited }: { ws: string; edited: boolean }) {
  const t = useTranslations('settings.topics.exclusions');
  const fetcher = useHubFetcher();
  const counts = useQuery(leadExclusionsQuery(fetcher, ws));
  if (counts.isPending) return null;
  const note = edited ? <p className="text-muted-foreground text-xs">{t('afterSave')}</p> : null;
  if (counts.isError) {
    return (
      <div className="flex flex-col gap-1">
        <p className="text-muted-foreground text-xs">{t('loadFailed')}</p>
        {note}
      </div>
    );
  }
  const { windowHours, items } = counts.data;
  const hits = items.filter((item) => item.posts > 0).sort((a, b) => b.posts - a.posts);
  return (
    <div className="flex flex-col gap-1">
      {hits.length === 0 ? (
        <p className="text-muted-foreground text-xs">{t('none', { hours: windowHours })}</p>
      ) : (
        <ul className="text-muted-foreground flex flex-col gap-0.5 text-xs" aria-label={t('label', { hours: windowHours })}>
          {hits.map((item) => (
            <li key={item.keyword} className="break-words">
              {t('count', { keyword: item.keyword, posts: item.posts, hours: windowHours })}
            </li>
          ))}
        </ul>
      )}
      {note}
    </div>
  );
}
