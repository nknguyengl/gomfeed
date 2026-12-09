import { z } from 'zod';
import { ErrorCode } from '../errors.ts';
import { IndustryId } from '../ids.ts';
import { Channel, SourceParams } from './sources.ts';

/**
 * The part of the lead prompts a workspace may change. The frame around it (task, output format,
 * scoring criteria, "no link in the first comment", answer in the post's language) is fixed.
 */
export const ServiceProfile = z.strictObject({
  /** What the workspace sells, one service per entry; empty: the industry profile says it. */
  services: z.array(z.string().trim().min(1).max(100)).max(20),
  /** How drafts sound ("xưng mình/bên mình, lịch sự, 2–4 câu"). */
  tone: z.string().trim().min(1).max(500),
  /** Anything else the drafter should know; may be empty. */
  notes: z.string().trim().max(2000),
  /** Where the workspace serves ("TP.HCM", "Úc, Singapore"); empty: anywhere. Older profiles have none. */
  area: z.string().trim().max(120).default(''),
});
export type ServiceProfile = z.infer<typeof ServiceProfile>;

/** Until an admin saves the settings and the workspace has no industry: nothing about what it sells. */
export const DEFAULT_SERVICE_PROFILE: ServiceProfile = {
  services: [],
  tone: 'Lịch sự, 2–4 câu. Mở đầu bằng nhu cầu của bài và hỏi một câu làm rõ.',
  notes: '',
  area: '',
};

/**
 * `approved`: offered to every workspace (a new industry joins as approved, `reviewed_by = 'auto'`);
 * `retired`: no longer offered, still read by the workspaces that use it. `pending` and `rejected`
 * remain on industries proposed before new ones were approved on creation.
 */
export const INDUSTRY_STATUSES = ['pending', 'approved', 'rejected', 'retired'] as const;
export const IndustryStatus = z.enum(INDUSTRY_STATUSES);
export type IndustryStatus = z.infer<typeof IndustryStatus>;

const criterion = z.string().trim().min(1).max(500);

/**
 * What each fixed score criterion means in the industry. The keys and their weights stay the
 * same for every industry, so the reply schema and the workspace's `minScore` keep their sense.
 */
export const ScoreCriteria = z.strictObject({
  /** The author needs the work for themselves (not a reseller, a job ad or a competitor). */
  realClient: criterion,
  /** What counts as a stated budget or deadline. */
  budgetOrDeadline: criterion,
  /** How the need matches what the business offers. */
  serviceMatch: criterion,
  /** What a concrete description of the need contains. */
  detail: criterion,
});
export type ScoreCriteria = z.infer<typeof ScoreCriteria>;

const IndustryKeywords = z.array(z.string().trim().min(2).max(60)).max(30);

/**
 * The fewest words an exclude keyword has. It is found anywhere in a post, diacritics aside, so a
 * single word ("bán" also matches "bạn") would keep buyers out too.
 */
export const EXCLUDE_KEYWORD_MIN_WORDS = 2;
export const isExcludeKeyword = (value: string): boolean => value.trim().split(/\s+/).length >= EXCLUDE_KEYWORD_MIN_WORDS;
export const ExcludeKeyword = z.string().trim().min(2).max(60).refine(isExcludeKeyword, { message: `An exclude keyword has at least ${EXCLUDE_KEYWORD_MIN_WORDS} words` });
const IndustryExcludeKeywords = z.array(ExcludeKeyword).max(30);

/** An industry as the lead prompts read it; written by the suggester or a person, never by code. */
export const IndustryProfile = z.strictObject({
  nameVi: z.string().trim().min(1).max(80),
  nameEn: z.string().trim().min(1).max(80),
  /** Who is a lead in this industry and who is not. */
  leadDefinition: z.string().trim().min(20).max(2000),
  scoreCriteria: ScoreCriteria,
  /** Offered as the workspace's keywords when it picks the industry. */
  defaultKeywords: IndustryKeywords,
  /**
   * Offered as the workspace's exclude keywords: what sellers, recruiters or competitors of the
   * industry write and buyers do not. Older profiles have none.
   */
  defaultExcludeKeywords: IndustryExcludeKeywords.default([]),
  /** Offered as the workspace's service profile when it picks the industry. */
  defaultServiceProfile: ServiceProfile,
});
export type IndustryProfile = z.infer<typeof IndustryProfile>;

/**
 * A profile written over an industry of the catalog: left out, the default exclude keywords keep
 * what the industry has, so a writer from before they existed does not empty them.
 */
export const IndustryProfileUpdate = IndustryProfile.extend({ defaultExcludeKeywords: IndustryExcludeKeywords.optional() });
export type IndustryProfileUpdate = z.infer<typeof IndustryProfileUpdate>;

/** An industry of the shared catalog. */
export const Industry = z.strictObject({
  id: IndustryId,
  ...IndustryProfile.shape,
  status: IndustryStatus,
});
export type Industry = z.infer<typeof Industry>;

/** Suggestions a workspace may ask for per rolling day: each one is a model call. */
export const INDUSTRY_SUGGESTIONS_PER_DAY = 10;

/** The longest website or fanpage link a member may give. */
export const SITE_URL_MAX = 500;

/** A website or fanpage link as the member typed it; the hub checks its shape before reading it. */
export const SiteUrl = z.string().trim().min(1).max(SITE_URL_MAX);

/** Characters of each optional answer about the buyers' words, at most. */
export const BUYER_ANSWER_MAX = 500;

const blankToUndefined = (s: string | undefined) => (s === '' ? undefined : s);

/**
 * `POST /api/w/:ws/industries/suggest` (`lead:configure`): a website or fanpage link of the
 * business, what it sells in the member's words, or both. Without a link the description needs
 * 10 characters; with one it may be left out. The hub reads the link and adds recent posts.
 * `buyerWords` (what customers write when they need the business) and `notBuyers` (who uses
 * those words without being a customer) are optional and shape the keywords.
 */
export const SuggestIndustryRequest = z
  .strictObject({
    url: SiteUrl.optional(),
    description: z.string().trim().max(1000).optional(),
    buyerWords: z.string().trim().max(BUYER_ANSWER_MAX).optional(),
    notBuyers: z.string().trim().max(BUYER_ANSWER_MAX).optional(),
  })
  .transform(({ url, description, buyerWords, notBuyers }) => ({
    url,
    description: blankToUndefined(description),
    buyerWords: blankToUndefined(buyerWords),
    notBuyers: blankToUndefined(notBuyers),
  }))
  .refine((r) => r.url !== undefined || (r.description?.length ?? 0) >= 10, {
    message: 'Give a link, or a description of at least 10 characters',
    path: ['description'],
  });
export type SuggestIndustryRequest = z.infer<typeof SuggestIndustryRequest>;

/**
 * Why a link could not be read (also the error code of a suggestion that had nothing else to go on): `URL_BLOCKED` the link is not a public web address (or the reader
 * refuses the site), `UNREACHABLE` the site did not answer or answered an error, `NOT_HTML` it is
 * a file, `TOO_LITTLE_TEXT` the page has almost no text, `READER_UNAVAILABLE` the reading service
 * is down, out of credit or busy.
 */
export const SITE_READ_PROBLEMS = ['URL_BLOCKED', 'UNREACHABLE', 'NOT_HTML', 'TOO_LITTLE_TEXT', 'READER_UNAVAILABLE'] as const;
export const SiteReadProblem = z.enum(SITE_READ_PROBLEMS);
export type SiteReadProblem = z.infer<typeof SiteReadProblem>;

/** What the suggestion was made from: a website, a fanpage, or the description only. */
export const SITE_READ_KINDS = ['website', 'facebook_page', 'description'] as const;
export const SiteReadKind = z.enum(SITE_READ_KINDS);
export type SiteReadKind = z.infer<typeof SiteReadKind>;

export const SiteRead = z.strictObject({
  kind: SiteReadKind,
  /** The link as the hub read it (normalized); null for `description`. */
  url: z.string().max(SITE_URL_MAX * 2).nullable(),
  /** Pages read: the home page and up to three of its pages; 0 when nothing was read. */
  pages: z.number().int().min(0),
  /** Characters of page text the model got. */
  chars: z.number().int().min(0),
  /** Set when the link could not be read and the suggestion fell back to the description. */
  problem: SiteReadProblem.nullable(),
});
export type SiteRead = z.infer<typeof SiteRead>;

/** The business as the model read it from the site and the description; the member may edit it. */
export const CompanyCard = z.strictObject({
  name: z.string().trim().max(120),
  summary: z.string().trim().max(500),
  services: z.array(z.string().trim().min(1).max(100)).max(10),
  /** Where it serves, as the site says ("TP.HCM", "Toàn quốc"); may be empty. */
  area: z.string().trim().max(120),
  /** Who buys from it, in a few words each. */
  customers: z.array(z.string().trim().min(1).max(120)).max(8),
});
export type CompanyCard = z.infer<typeof CompanyCard>;

/** The public sources a suggestion may propose: read by the hub, no account needed. */
export const SUGGESTED_SOURCE_KINDS = ['threads.search', 'reddit.search', 'reddit.subreddit', 'bluesky.search', 'facebook.group'] as const;

/**
 * The public sources the industry catalog may list: the suggested kinds, and the ones only an
 * operator adds (forum boards, YouTube channels and searches, TikTok searches), which no suggestion proposes.
 */
export const CATALOG_SOURCE_KINDS = [...SUGGESTED_SOURCE_KINDS, 'forum.board', 'youtube.channel', 'youtube.search', 'tiktok.search'] as const;

/** Enabled `youtube.search` sources the whole catalog lists at most: each spends one of the day's searches. */
export const YOUTUBE_SEARCH_SOURCES_MAX = 60;

/**
 * Enabled `tiktok.search` sources the whole catalog lists at most: each spends one of the day's
 * searches, and the day allows a few more searches than this so a feed's jittered schedule fits.
 */
export const TIKTOK_SEARCH_SOURCES_MAX = 40;

/** A public source worth following, as `CreateSourceInput` fields with the `public` backend. */
export const SourceSuggestion = z.strictObject({
  channel: Channel,
  action: z.string().min(1).max(32),
  params: SourceParams,
  /** Why, in a short sentence. */
  why: z.string().trim().max(200),
});
export type SourceSuggestion = z.infer<typeof SourceSuggestion>;

/** Sources a suggestion proposes at most. */
export const SUGGESTED_SOURCES_MAX = 8;

/** Sources a suggestion carries at least: searches from the industry's keywords make up the rest. */
export const SUGGESTED_SOURCES_MIN = 6;

/** Characters of the Vietnamese sentence on who the customers are, at most. */
export const LEAD_SUMMARY_MAX = 600;

/** The suggestion: an industry of the catalog the workspace can see, or a new profile. Exactly one is set. */
export const IndustrySuggestion = z
  .strictObject({
    match: Industry.nullable(),
    proposal: IndustryProfile.nullable(),
    /** Why, in one or two sentences of the model. */
    reason: z.string().trim().max(500),
    /** Who the customers are and what they write, in Vietnamese; absent when the model left it out. */
    leadSummaryVi: z.string().trim().max(LEAD_SUMMARY_MAX).optional(),
    company: CompanyCard,
    read: SiteRead,
    /** Sources the workspace will add as its own: empty when the matched industry has a catalog. */
    sources: z.array(SourceSuggestion).max(SUGGESTED_SOURCES_MAX),
    /** What the system reads for the matched industry, by kind: never a key. */
    catalogKinds: z.array(z.strictObject({ channel: Channel, action: z.string(), count: z.number().int().min(1) })).default([]),
    /** The keywords this workspace starts with, in its buyers' words; the industry's defaults when the model gave none. */
    keywords: IndustryKeywords.default([]),
    /** The exclude keywords this workspace starts with; the industry's defaults when the model gave none. */
    excludeKeywords: IndustryExcludeKeywords.default([]),
  })
  .refine((s) => (s.match === null) !== (s.proposal === null), { message: 'Exactly one of match and proposal is set' });
export type IndustrySuggestion = z.infer<typeof IndustrySuggestion>;

/** What the business card looks like while the model is still writing it: any field may be missing. */
export const CompanyDraft = CompanyCard.partial();
export type CompanyDraft = z.infer<typeof CompanyDraft>;

/** What the model is writing: the business card, then the industry, then the sources. */
export const SUGGEST_STAGES = ['company', 'industry', 'sources'] as const;

/**
 * One event of `POST /api/w/:ws/industries/suggest/stream`, an SSE `data:` line each, in this
 * order: `reading` and `read` when there is a link, `thinking` when the model starts, `draft` as it
 * writes, then exactly one `done` or `error`. `error` carries the status and code the plain
 * `suggest` route would answer with. Comment lines keep the stream alive while nothing happens.
 */
export const SuggestEvent = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('reading'), kind: z.enum(['website', 'facebook_page']), host: z.string().max(SITE_URL_MAX) }),
  z.strictObject({ type: z.literal('read'), read: SiteRead }),
  z.strictObject({ type: z.literal('thinking') }),
  z.strictObject({ type: z.literal('draft'), stage: z.enum(SUGGEST_STAGES), company: CompanyDraft }),
  z.strictObject({ type: z.literal('done'), suggestion: IndustrySuggestion }),
  z.strictObject({ type: z.literal('error'), status: z.number().int().min(400).max(599), code: ErrorCode, message: z.string().max(500) }),
]);
export type SuggestEvent = z.infer<typeof SuggestEvent>;

/**
 * `POST /api/w/:ws/industries` (`lead:configure`, any plan): adds the profile to the shared catalog
 * as approved (or reuses the approved industry of the same name) and makes it the workspace's
 * industry. Answers the lead settings.
 */
export const CreateIndustryRequest = z.strictObject({ profile: IndustryProfile });
export type CreateIndustryRequest = z.infer<typeof CreateIndustryRequest>;
