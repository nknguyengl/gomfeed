'use client';

import type { CompanyCard, IndustrySuggestion } from '@gomfeed/contracts';
import { MapPinIcon, TriangleAlertIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';

import { FormField } from '@/components/app/form-field';
import { Alert, AlertDescription } from '@/components/reui/alert';
import { Badge } from '@/components/reui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { industryName } from '@/features/settings/industry-picker';
import { splitList } from '@/features/settings/lead-settings-draft';

/** The card's lists as one entry per line, cut to what the contract keeps. */
const linesOf = (text: string, max: number, length: number) =>
  splitList(text)
    .slice(0, max)
    .map((line) => line.slice(0, length));

interface ConfirmProfileProps {
  suggestion: IndustrySuggestion;
  company: CompanyCard;
  onChange: (company: CompanyCard) => void;
  /** Why only part of the link was read, when it was not. */
  readProblem: string | null;
  /** The profile form is open: the step's action waits for it. */
  onEditingChange: (editing: boolean) => void;
}

/** The business and the clients to find as the research understood them, with an in-place correction. */
export function ConfirmProfile({ suggestion, company, onChange, readProblem, onEditingChange }: ConfirmProfileProps) {
  const t = useTranslations('onboarding.company');
  const ti = useTranslations('onboarding.industry');
  const tp = useTranslations('onboarding.problems');
  const locale = useLocale();
  const [editing, setEditing] = useState(false);
  const industry = (suggestion.match ?? suggestion.proposal)!;
  const kind = suggestion.match ? 'match' : 'proposal';
  // The research writes the lead definition in English for scoring; a Vietnamese seller reads who the customers are in Vietnamese.
  const vietnamese = locale === 'vi';
  const summary = vietnamese ? suggestion.leadSummaryVi : industry.leadDefinition;
  const customersAsChips = Boolean(summary) && company.customers.length > 0;
  const edit = (on: boolean) => {
    setEditing(on);
    onEditingChange(on);
  };

  return (
    <div className="flex flex-col gap-5">
      {readProblem ? (
        <Alert variant="warning" role="note">
          <TriangleAlertIcon aria-hidden />
          <AlertDescription>
            {tp('fellBack')} {readProblem}
          </AlertDescription>
        </Alert>
      ) : null}
      {editing ? (
        <ProfileForm
          company={company}
          onSave={(next) => {
            onChange(next);
            edit(false);
          }}
          onCancel={() => edit(false)}
        />
      ) : (
        <>
          <div className="grid items-stretch gap-5 lg:grid-cols-2">
            <Card className="gap-3.5 p-5" role="region" aria-labelledby="onboarding-company-title">
              <span id="onboarding-company-title" className="text-muted-foreground text-sm font-medium">
                {t('title')}
              </span>
              <div className="flex flex-col gap-1.5">
                {company.name ? (
                  <strong className="text-h2 font-semibold tracking-tight">{company.name}</strong>
                ) : (
                  <span className="flex flex-wrap items-center gap-x-2">
                    <strong className="text-h2 font-semibold tracking-tight">{t('unnamed')}</strong>
                    <Button type="button" variant="ghost" className="text-link -ml-1" onClick={() => edit(true)}>
                      {t('addName')}
                    </Button>
                  </span>
                )}
                {company.summary ? <p className="text-body text-muted-foreground">{company.summary}</p> : null}
              </div>
              {company.services.length > 0 ? (
                <ul className="flex flex-wrap gap-1.5" aria-label={t('services')}>
                  {company.services.map((service) => (
                    <li key={service}>
                      <Badge variant="secondary">{service}</Badge>
                    </li>
                  ))}
                </ul>
              ) : null}
              {company.area ? (
                <p className="text-muted-foreground flex items-center gap-1.5 text-sm">
                  <MapPinIcon aria-hidden className="size-4" />
                  <span>
                    <span className="sr-only">{t('area')}: </span>
                    {company.area}
                  </span>
                </p>
              ) : null}
            </Card>
            <Card className="bg-primary/5 ring-1 ring-primary/20 gap-3.5 p-5" role="region" aria-labelledby="onboarding-customers-title">
              <span id="onboarding-customers-title" className="text-link text-sm font-medium">
                {ti('customersTitle')}
              </span>
              {summary ? <p className="text-body">{summary}</p> : company.customers.length > 0 ? <p className="text-body">{company.customers.join(' · ')}</p> : null}
              {customersAsChips ? (
                <ul className="flex flex-wrap gap-1.5" aria-label={t('customers')}>
                  {company.customers.map((customer) => (
                    <li key={customer}>
                      <Badge variant="outline">{customer}</Badge>
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="info-light">{ti('label', { name: industryName(industry, locale) })}</Badge>
                <span className="text-muted-foreground text-xs">{ti(kind)}</span>
              </div>
              {suggestion.reason ? <p className="text-muted-foreground text-sm">{suggestion.reason}</p> : null}
              {kind === 'proposal' ? <p className="text-muted-foreground text-xs">{ti('proposalHint')}</p> : null}
              {vietnamese ? (
                <details className="text-sm">
                  <summary className="text-muted-foreground cursor-pointer">{ti('definition')}</summary>
                  <p className="text-muted-foreground mt-1.5" lang="en">
                    {industry.leadDefinition}
                  </p>
                </details>
              ) : null}
            </Card>
          </div>
          <p className="text-body flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground">{t('wrong')}</span>
            <Button type="button" variant="ghost" className="text-link -ml-1" onClick={() => edit(true)}>
              {t('edit')}
            </Button>
          </p>
        </>
      )}
    </div>
  );
}

/** The profile's fields, applied to the draft only when saved. */
function ProfileForm({ company, onSave, onCancel }: { company: CompanyCard; onSave: (company: CompanyCard) => void; onCancel: () => void }) {
  const t = useTranslations('onboarding.company');
  const [draft, setDraft] = useState(company);
  // Lists are edited as text, so a line being typed is not dropped mid-word.
  const [services, setServices] = useState(company.services.join('\n'));
  const [customers, setCustomers] = useState(company.customers.join('\n'));
  return (
    <Card className="gap-4.5 p-5" role="region" aria-labelledby="onboarding-edit-title">
      <h2 id="onboarding-edit-title" className="text-h2 font-semibold">
        {t('editTitle')}
      </h2>
      <div className="grid gap-4.5 lg:grid-cols-2">
        <FormField label={t('name')}>
          {(control) => <Input {...control} maxLength={120} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />}
        </FormField>
        <FormField label={t('area')}>
          {(control) => <Input {...control} maxLength={120} value={draft.area} onChange={(e) => setDraft({ ...draft, area: e.target.value })} />}
        </FormField>
      </div>
      <FormField label={t('summary')}>
        {(control) => <Textarea {...control} rows={2} maxLength={500} value={draft.summary} onChange={(e) => setDraft({ ...draft, summary: e.target.value })} />}
      </FormField>
      <div className="grid gap-4.5 lg:grid-cols-2">
        <FormField label={t('services')} description={t('servicesHint')}>
          {(control) => <Textarea {...control} rows={3} value={services} onChange={(e) => setServices(e.target.value)} />}
        </FormField>
        <FormField label={t('customers')} description={t('customersHint')}>
          {(control) => <Textarea {...control} rows={3} value={customers} onChange={(e) => setCustomers(e.target.value)} />}
        </FormField>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => onSave({ ...draft, services: linesOf(services, 10, 100), customers: linesOf(customers, 8, 120) })}>
          {t('save')}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('cancel')}
        </Button>
      </div>
    </Card>
  );
}
