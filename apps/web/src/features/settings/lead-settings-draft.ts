import { type LeadLanguage, type LeadSettings, LeadSettingsInput } from '@gomfeed/contracts';
import type { z } from 'zod';

import { percentText, scoreOfPercent } from '@/lib/percent';

/** The lead settings as typed: lists are tags, numbers are text until checked. */
export interface LeadSettingsDraft {
  /** The confirmed industry; null until the workspace confirms one. */
  industryId: LeadSettings['industryId'];
  keywords: string[];
  /** Words that keep a post from being screened, whatever else it matches. */
  excludeKeywords: string[];
  minScore: string;
  staleAfterHours: string;
  /** The language the model writes lead reasons in. */
  language: LeadLanguage;
  services: string[];
  /** Where the business takes clients; empty for anywhere. */
  area: string;
  tone: string;
  notes: string;
  /** Source id → member id; a source missing here, or mapped to '', feeds the shared pool. */
  rules: Record<string, string>;
}

export type LeadSettingsField = 'industryId' | 'keywords' | 'excludeKeywords' | 'minScore' | 'staleAfterHours' | 'services' | 'area' | 'tone' | 'notes' | 'rules';

/** Why a field was refused: a check of the form, or the hub schema's issue (worded by the error map). */
export type LeadSettingsIssue =
  | { code: 'scoreRange' | 'hoursRange' }
  | { code: 'entry'; entry: 'keyword' | 'service'; index: number; message: string }
  | { code: 'schema'; message: string };

export type LeadSettingsErrors = Partial<Record<LeadSettingsField, LeadSettingsIssue>>;
export type LeadSettingsResult = { ok: true; value: LeadSettingsInput } | { ok: false; errors: LeadSettingsErrors };

export function leadSettingsDraftOf(settings: LeadSettings): LeadSettingsDraft {
  return {
    industryId: settings.industryId,
    keywords: [...settings.keywords],
    excludeKeywords: [...settings.excludeKeywords],
    minScore: percentText(settings.minScore),
    staleAfterHours: String(settings.staleAfterHours),
    language: settings.language,
    services: [...settings.serviceProfile.services],
    area: settings.serviceProfile.area,
    tone: settings.serviceProfile.tone,
    notes: settings.serviceProfile.notes,
    rules: Object.fromEntries(settings.assignmentRules.map((rule) => [rule.sourceId, rule.memberId])),
  };
}

/** Whether two drafts would save the same settings: a rule set to '' does not count. */
export function sameLeadSettingsDraft(a: LeadSettingsDraft, b: LeadSettingsDraft): boolean {
  const canon = ({ rules, ...rest }: LeadSettingsDraft) =>
    JSON.stringify([rest, Object.entries(rules).filter(([, member]) => member !== '').sort(([x], [y]) => x.localeCompare(y))]);
  return canon(a) === canon(b);
}

/** Entries of a list typed one per line (or by other separators), trimmed, without repeats. */
export function splitList(text: string, separators: RegExp = /\n/): string[] {
  return cleanTags(text.split(separators));
}

/** Tags trimmed, without empty ones or repeats. */
const cleanTags = (tags: readonly string[]): string[] => [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];

const FIELD_OF_PATH: Record<string, LeadSettingsField> = {
  industryId: 'industryId',
  keywords: 'keywords',
  excludeKeywords: 'excludeKeywords',
  minScore: 'minScore',
  staleAfterHours: 'staleAfterHours',
  services: 'services',
  area: 'area',
  tone: 'tone',
  notes: 'notes',
  assignmentRules: 'rules',
};

const ENTRY_OF_FIELD: Partial<Record<LeadSettingsField, 'keyword' | 'service'>> = { keywords: 'keyword', excludeKeywords: 'keyword', services: 'service' };

/**
 * Checks the draft against the hub's schema. Rules naming a source no longer in `sourceIds` are
 * dropped (the hub refuses them); an empty member means the shared pool.
 */
export function parseLeadSettings(draft: LeadSettingsDraft, sourceIds: ReadonlySet<string>, errorMap?: z.core.$ZodErrorMap): LeadSettingsResult {
  const errors: LeadSettingsErrors = {};
  const minScore = scoreOfPercent(draft.minScore);
  if (minScore === null) errors.minScore = { code: 'scoreRange' };
  const hours = draft.staleAfterHours.trim();
  if (!/^\d+$/.test(hours) || Number(hours) < 1 || Number(hours) > 720) errors.staleAfterHours = { code: 'hoursRange' };
  if (Object.keys(errors).length > 0 || minScore === null) return { ok: false, errors };

  const parsed = LeadSettingsInput.safeParse(
    {
      industryId: draft.industryId,
      keywords: cleanTags(draft.keywords),
      excludeKeywords: cleanTags(draft.excludeKeywords),
      minScore,
      staleAfterHours: Number(hours),
      language: draft.language,
      serviceProfile: { services: cleanTags(draft.services), area: draft.area, tone: draft.tone, notes: draft.notes },
      assignmentRules: Object.entries(draft.rules)
        .filter(([sourceId, memberId]) => memberId !== '' && sourceIds.has(sourceId))
        .map(([sourceId, memberId]) => ({ sourceId, memberId })),
    },
    errorMap ? { error: errorMap } : undefined,
  );
  if (parsed.success) return { ok: true, value: parsed.data };

  for (const issue of parsed.error.issues) {
    const [head, second, third] = issue.path;
    const key = head === 'serviceProfile' ? second : head;
    const field = typeof key === 'string' ? FIELD_OF_PATH[key] : undefined;
    if (!field || errors[field]) continue;
    const index = head === 'serviceProfile' ? third : second;
    const entry = ENTRY_OF_FIELD[field];
    errors[field] = entry && typeof index === 'number' ? { code: 'entry', entry, index, message: issue.message } : { code: 'schema', message: issue.message };
  }
  return { ok: false, errors: Object.keys(errors).length > 0 ? errors : { keywords: { code: 'schema', message: parsed.error.issues[0]?.message ?? '' } } };
}
