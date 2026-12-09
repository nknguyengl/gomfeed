import { IndustryProfile, type SystemIndustryDetail } from '@gomfeed/contracts';
import type { z } from 'zod';

/** The score criteria, in the order the form shows them. */
export const CRITERIA = ['realClient', 'budgetOrDeadline', 'serviceMatch', 'detail'] as const;
export type Criterion = (typeof CRITERIA)[number];

/** Every field of an industry's profile, as the form edits it: nothing of the stored profile is left out. */
export interface IndustryProfileDraft {
  nameVi: string;
  nameEn: string;
  leadDefinition: string;
  criteria: Record<Criterion, string>;
  keywords: string[];
  excludeKeywords: string[];
  services: string[];
  tone: string;
  notes: string;
  area: string;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const texts = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** The stored profile as a draft; a part stored in another shape starts blank, for the admin to fill. */
export function industryProfileDraftOf(industry: SystemIndustryDetail): IndustryProfileDraft {
  const criteria = record(industry.scoreCriteria);
  const service = record(industry.defaultServiceProfile);
  return {
    nameVi: industry.nameVi,
    nameEn: industry.nameEn,
    leadDefinition: industry.leadDefinition,
    criteria: Object.fromEntries(CRITERIA.map((key) => [key, text(criteria[key])])) as Record<Criterion, string>,
    keywords: texts(industry.defaultKeywords),
    excludeKeywords: texts(industry.defaultExcludeKeywords),
    services: texts(service.services),
    tone: text(service.tone),
    notes: text(service.notes),
    area: text(service.area),
  };
}

/** The profile the draft stands for, before the contract checks it. */
function profileInput(draft: IndustryProfileDraft) {
  return {
    nameVi: draft.nameVi,
    nameEn: draft.nameEn,
    leadDefinition: draft.leadDefinition,
    scoreCriteria: draft.criteria,
    defaultKeywords: draft.keywords,
    defaultExcludeKeywords: draft.excludeKeywords,
    defaultServiceProfile: { services: draft.services, tone: draft.tone, notes: draft.notes, area: draft.area },
  };
}

/** Each refused field's message, by the path of the issue, as `scoreCriteria.detail` or `defaultServiceProfile.tone`. */
export type ProfileErrors = Partial<Record<string, string>>;

/** The draft checked by the contract's own schema, the one the hub checks it with. */
export function parseIndustryProfile(draft: IndustryProfileDraft, errorMap?: z.core.$ZodErrorMap): { ok: true; value: IndustryProfile } | { ok: false; errors: ProfileErrors } {
  const parsed = IndustryProfile.safeParse(profileInput(draft), errorMap ? { error: errorMap } : undefined);
  if (parsed.success) return { ok: true, value: parsed.data };
  const errors: ProfileErrors = {};
  for (const issue of parsed.error.issues) {
    // A tag list's issue may name one tag: it shows on the list.
    const path = issue.path.filter((part) => typeof part === 'string').join('.');
    errors[path] ??= issue.message;
  }
  return { ok: false, errors };
}

/** The top-level parts of the profile the new one changes, in the order the hub stores them. */
export function changedProfileParts(next: IndustryProfile, industry: SystemIndustryDetail): (keyof IndustryProfile)[] {
  const stored: Record<keyof IndustryProfile, unknown> = {
    nameVi: industry.nameVi,
    nameEn: industry.nameEn,
    leadDefinition: industry.leadDefinition,
    scoreCriteria: industry.scoreCriteria,
    defaultKeywords: industry.defaultKeywords,
    defaultExcludeKeywords: industry.defaultExcludeKeywords,
    defaultServiceProfile: industry.defaultServiceProfile,
  };
  return (Object.keys(stored) as (keyof IndustryProfile)[]).filter((key) => stableJson(next[key]) !== stableJson(stored[key]));
}

/** JSON with object keys sorted, so the same value always reads the same. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : v,
  );
}
