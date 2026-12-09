import { z } from 'zod';
import { IndustryId, MemberId, SourceId } from '../ids.ts';
import { Timestamp } from './common.ts';
import { ExcludeKeyword, Industry, ServiceProfile, SiteUrl } from './industries.ts';

/** Leads from `sourceId` go straight to `memberId` instead of the shared pool. */
export const AssignmentRule = z.strictObject({
  sourceId: SourceId,
  memberId: MemberId,
});
export type AssignmentRule = z.infer<typeof AssignmentRule>;

/** The languages the model writes a lead's reasons in. */
export const LEAD_LANGUAGES = ['vi', 'en'] as const;
export const LeadLanguage = z.enum(LEAD_LANGUAGES);
export type LeadLanguage = z.infer<typeof LeadLanguage>;

export const DEFAULT_LEAD_SETTINGS = {
  keywords: [],
  excludeKeywords: [],
  minScore: 0.6,
  staleAfterHours: 72,
  language: 'vi',
} as const;

/** Words matched without regard to case and Vietnamese diacritics. */
const KeywordList = z.array(z.string().trim().min(2).max(60)).max(50);
const ExcludeKeywordList = z.array(ExcludeKeyword).max(50);

const LeadSettingsFields = {
  /**
   * What the workspace finds leads for: posts the classifier marks as matching it are screened.
   * null: no industry yet, nothing is screened. An industry the workspace cannot see is `BAD_INPUT`.
   */
  industryId: IndustryId.nullable(),
  /**
   * An item whose text contains one of these words (without regard to case and Vietnamese
   * diacritics) is screened too, whatever the classifier said. Without an industry nothing is.
   */
  keywords: KeywordList,
  /** Leads scoring below this are kept but not drafted. */
  minScore: z.number().min(0).max(1),
  /** A lead not yet approved whose post is older than this becomes `stale`. */
  staleAfterHours: z.number().int().min(1).max(720),
  serviceProfile: ServiceProfile,
  /** At most one rule per source. */
  assignmentRules: z
    .array(AssignmentRule)
    .max(200)
    .refine((rules) => new Set(rules.map((r) => r.sourceId)).size === rules.length, 'one rule per source'),
};

/** `GET /api/w/:ws/topics` (`lead:read`); defaults until an admin saves. */
export const LeadSettings = z.strictObject({
  ...LeadSettingsFields,
  /**
   * An item whose text contains one of these words (matched like `keywords`) is never screened,
   * even when it matches the industry or a keyword.
   */
  excludeKeywords: ExcludeKeywordList,
  /** The website or fanpage the workspace was set up from; null: none given. */
  siteUrl: z.string().nullable(),
  /** The language the model writes the reasons of new leads in. */
  language: LeadLanguage,
  /** The profile of `industryId`, read only. */
  industry: Industry.nullable(),
  /** null: never saved, the defaults apply. */
  updatedAt: Timestamp.nullable(),
});
export type LeadSettings = z.infer<typeof LeadSettings>;

/**
 * `PUT /api/w/:ws/topics` (`lead:configure`): replaces the whole settings. A rule naming a source
 * or member that is not in the workspace is `BAD_INPUT`. A new threshold or profile applies to
 * leads scored or drafted from then on.
 */
export const LeadSettingsInput = z.strictObject({
  ...LeadSettingsFields,
  /** Left out: the saved exclusions stay. */
  excludeKeywords: ExcludeKeywordList.optional(),
  /** Left out: the saved link stays. */
  siteUrl: SiteUrl.nullable().optional(),
  /** Left out: the saved language stays (Vietnamese until one is saved). */
  language: LeadLanguage.optional(),
});
export type LeadSettingsInput = z.infer<typeof LeadSettingsInput>;

/**
 * `GET /api/w/:ws/topics/exclusions` (`lead:configure`): for each saved exclude keyword, the posts
 * of the last `windowHours` (the workspace's `staleAfterHours`) that would be screened but for it.
 */
export const LeadExclusionCounts = z.strictObject({
  windowHours: z.number().int().min(1),
  items: z.array(z.strictObject({ keyword: z.string(), posts: z.number().int().min(0) })),
});
export type LeadExclusionCounts = z.infer<typeof LeadExclusionCounts>;
