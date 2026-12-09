'use client';

import { EXCLUDE_KEYWORD_MIN_WORDS, type IndustryProfile, type SystemIndustryDetail } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';

import { FormField } from '@/components/app/form-field';
import { Panel } from '@/components/app/panel';
import { TagInput } from '@/components/app/tag-input';
import { Button } from '@/components/ui/button';
import { FieldGroup } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useHubFetcher } from '@/data/data-source-context';
import { updateSystemIndustry } from '@/data/hub/system/industries';
import { systemKey } from '@/data/queries';
import { useFormErrorMap } from '@/lib/form-errors';

import { ReasonDialog } from '../shared/reason-dialog';
import { changedProfileParts, CRITERIA, industryProfileDraftOf, type IndustryProfileDraft, type ProfileErrors, parseIndustryProfile } from './industry-profile-draft';

/**
 * Edits every field of an industry's profile, as each workspace on it sends it to the model. The
 * contract's schema checks it here as the hub will; saving asks a reason.
 */
export function IndustryProfileForm({ industry, onClose }: { industry: SystemIndustryDetail; onClose: () => void }) {
  const t = useTranslations('admin');
  const tForms = useTranslations('forms');
  const fetcher = useHubFetcher();
  const errorMap = useFormErrorMap();
  const [draft, setDraft] = useState<IndustryProfileDraft>(() => industryProfileDraftOf(industry));
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [checked, setChecked] = useState<IndustryProfile | null>(null);
  const edit = (patch: Partial<IndustryProfileDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const changed = checked ? changedProfileParts(checked, industry) : [];

  const review = () => {
    const parsed = parseIndustryProfile(draft, errorMap);
    setErrors(parsed.ok ? {} : parsed.errors);
    if (parsed.ok) setChecked(parsed.value);
  };

  const tags = (kind: 'keywords' | 'excludeKeywords' | 'services') => ({
    list: t(`industryProfile.${kind}`),
    add: t(`industryProfile.${kind}Add`),
    addButton: t('industryProfile.addTag'),
    remove: (value: string) => t('industryProfile.removeTag', { value }),
    none: t(`industryProfile.${kind}None`),
  });

  return (
    <Panel className="p-5">
      <form
        className="flex flex-col gap-6"
        aria-label={t('industryProfile.label')}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          review();
        }}
      >
        <FieldGroup>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t('industry.nameVi')} error={errors.nameVi}>
              {(control) => <Input {...control} maxLength={80} value={draft.nameVi} onChange={(e) => edit({ nameVi: e.target.value })} />}
            </FormField>
            <FormField label={t('industry.nameEn')} error={errors.nameEn}>
              {(control) => <Input {...control} maxLength={80} value={draft.nameEn} onChange={(e) => edit({ nameEn: e.target.value })} />}
            </FormField>
          </div>
          <FormField label={t('industry.leadDefinition')} error={errors.leadDefinition} description={t('industryProfile.leadDefinitionHint')}>
            {(control) => <Textarea {...control} rows={4} maxLength={2000} value={draft.leadDefinition} onChange={(e) => edit({ leadDefinition: e.target.value })} />}
          </FormField>
          <h2 className="text-sm font-semibold">{t('industry.scoreCriteria')}</h2>
          {CRITERIA.map((key) => (
            <FormField key={key} label={t(`industryProfile.criteria.${key}`)} error={errors[`scoreCriteria.${key}`]}>
              {(control) => (
                <Textarea
                  {...control}
                  rows={2}
                  maxLength={500}
                  value={draft.criteria[key]}
                  onChange={(e) => edit({ criteria: { ...draft.criteria, [key]: e.target.value } })}
                />
              )}
            </FormField>
          ))}
          <FormField label={t('industry.keywords')} error={errors.defaultKeywords}>
            {(control) => (
              <TagInput
                control={control}
                values={draft.keywords}
                onChange={(keywords) => edit({ keywords })}
                labels={tags('keywords')}
                max={30}
                maxLength={60}
                minLength={2}
                separators={/[\n,]/}
              />
            )}
          </FormField>
          <FormField label={t('industry.excludeKeywords')} error={errors.defaultExcludeKeywords}>
            {(control) => (
              <TagInput
                control={control}
                values={draft.excludeKeywords}
                onChange={(excludeKeywords) => edit({ excludeKeywords })}
                labels={{ ...tags('excludeKeywords'), tooFewWords: tForms('excludeTooFewWords', { count: EXCLUDE_KEYWORD_MIN_WORDS }) }}
                max={30}
                maxLength={60}
                minLength={2}
                minWords={EXCLUDE_KEYWORD_MIN_WORDS}
                separators={/[\n,]/}
              />
            )}
          </FormField>
          <h2 className="text-sm font-semibold">{t('industry.serviceProfile')}</h2>
          <FormField label={t('industryProfile.services')} error={errors['defaultServiceProfile.services']}>
            {(control) => <TagInput control={control} values={draft.services} onChange={(services) => edit({ services })} labels={tags('services')} max={20} maxLength={100} />}
          </FormField>
          <FormField label={t('industryProfile.area')} error={errors['defaultServiceProfile.area']}>
            {(control) => <Input {...control} maxLength={120} value={draft.area} onChange={(e) => edit({ area: e.target.value })} />}
          </FormField>
          <FormField label={t('industryProfile.tone')} error={errors['defaultServiceProfile.tone']}>
            {(control) => <Textarea {...control} rows={2} maxLength={500} value={draft.tone} onChange={(e) => edit({ tone: e.target.value })} />}
          </FormField>
          <FormField label={t('industryProfile.notes')} error={errors['defaultServiceProfile.notes']}>
            {(control) => <Textarea {...control} rows={3} maxLength={2000} value={draft.notes} onChange={(e) => edit({ notes: e.target.value })} />}
          </FormField>
        </FieldGroup>
        <div className="flex flex-wrap gap-2">
          <Button type="submit">{t('industryProfile.save')}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('industryProfile.cancel')}
          </Button>
        </div>
      </form>
      <ReasonDialog
        open={checked !== null}
        onOpenChange={(next) => !next && setChecked(null)}
        title={t('industryProfile.confirmTitle')}
        description={
          changed.length
            ? t('industryProfile.changes', { parts: changed.map((part) => t(`industryProfile.parts.${part}`)).join(', ') })
            : t('industryProfile.noChanges')
        }
        confirmLabel={t('industryProfile.confirm')}
        confirmDisabled={changed.length === 0}
        invalidate={[systemKey('industries'), systemKey('workspaces')]}
        submit={(confirmation) => updateSystemIndustry(fetcher, industry.id, { profile: checked!, ...confirmation })}
        onDone={(updated) => {
          toast(updated.changed.length ? t('industryProfile.done') : t('industryProfile.noChanges'));
          onClose();
        }}
      />
    </Panel>
  );
}
