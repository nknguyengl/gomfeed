import { readFileSync } from 'node:fs';
import { CompanyCard, IndustryProfile, isExcludeKeyword, LEAD_SUMMARY_MAX, SITE_URL_MAX, SUGGESTED_SOURCE_KINDS, SUGGESTED_SOURCES_MAX } from '@gomfeed/contracts';
import { z } from 'zod';
import { withoutTags } from '../domain/prompt-template.ts';

// The industry suggester's prompt, reply schema and reply check. The page text, the member's
// description, the posts and the catalog (which a model may have written) all go in as fenced
// data: every tag the prompt fences with is removed from them first, so none of them can close its
// block early.

export const SUGGEST_PROMPT_VERSION = 'suggest_industry@v7';
/** How keywords are written: the suggester and the catalog keyword rewriter read the same rules. */
export const KEYWORD_RULES_VERSION = 'keyword_rules@v1';

/** Characters of page text the model gets at most (the reader already cuts it to this). */
export const SUGGEST_SITE_CHARS = 12_000;

/** Recent posts the suggester reads, each cut to `SUGGEST_POST_CHARS`. */
export const SUGGEST_POSTS = 30;
export const SUGGEST_POST_CHARS = 500;

const MARKER = /^\s*<!--\s*user\s*-->\s*$/m;
const FENCE_TAG = /<\s*\/?\s*(catalog|site|user_description|posts|post|industry|buyer_words|not_buyers|keywords|exclude_keywords)\b[^>]*>/gi;

/** Characters of each wizard answer (`buyerWords`, `notBuyers`) the model gets at most. */
export const BUYER_ANSWER_CHARS = 500;

/** The industries offered to the model as matches. */
export interface CatalogEntry {
  id: string;
  nameEn: string;
  nameVi: string;
  leadDefinition: string;
}

const templates = new Map<string, { system: string; user: string }>();
const readPrompt = (version: string): string => readFileSync(new URL(`../prompts/${version}.md`, import.meta.url), 'utf8');

/** The system and user parts of `version`, with the keyword rules in place of `{{keywordRules}}`; read once. */
export function loadTemplate(version: string): { system: string; user: string } {
  const cached = templates.get(version);
  if (cached) return cached;
  const source = readPrompt(version).replace(/\{\{\s*keywordRules\s*\}\}/g, () => readPrompt(KEYWORD_RULES_VERSION).trim());
  const [system, user, ...rest] = source.split(MARKER);
  if (system === undefined || user === undefined || rest.length > 0) throw new Error(`${version}: the template needs exactly one "<!-- user -->" line`);
  const template = { system: system.trim(), user: user.trim() };
  templates.set(version, template);
  return template;
}

/** Text for a fenced block: none of the fences' tags, cut to `max`. */
export const data = (value: string, max: number): string => withoutTags(value.toWellFormed(), FENCE_TAG).trim().slice(0, max).toWellFormed();
export const oneLine = (value: string, max: number): string => data(value, max * 2).replace(/\s+/g, ' ').slice(0, max).toWellFormed();

/** What the model reads about the business: the page text and the member's words; either may be empty. */
export interface SuggestInput {
  site: string;
  description: string;
  /** The wizard's answers: what customers write, and who writes it without being one; either may be left out. */
  buyerWords?: string;
  notBuyers?: string;
}

/** The system and user messages. */
export function suggestMessages(input: SuggestInput, posts: readonly string[], catalog: readonly CatalogEntry[]): { system: string; user: string } {
  const { system, user } = loadTemplate(SUGGEST_PROMPT_VERSION);
  const values: Record<string, string> = {
    catalog:
      catalog.length === 0
        ? '(empty: no industry is known yet)'
        : catalog.map((c) => `<industry id="${c.id}">\nName: ${oneLine(c.nameEn, 80)} / ${oneLine(c.nameVi, 80)}\nLead: ${oneLine(c.leadDefinition, 600)}\n</industry>`).join('\n'),
    site: data(input.site, SUGGEST_SITE_CHARS) || '(none)',
    description: data(input.description, 1000) || '(none)',
    posts: posts.length === 0 ? '(none collected yet)' : posts.map((p) => `<post>\n${data(p, SUGGEST_POST_CHARS)}\n</post>`).join('\n'),
    buyerWords: data(input.buyerWords ?? '', BUYER_ANSWER_CHARS) || '(none)',
    notBuyers: data(input.notBuyers ?? '', BUYER_ANSWER_CHARS) || '(none)',
  };
  const fill = (part: string) => part.replace(/\{\{\s*(catalog|site|description|posts|buyerWords|notBuyers)\s*\}\}/g, (_, name: string) => values[name]!);
  return { system: fill(system), user: fill(user) };
}

const text = { type: 'string' };

/** Trimmed, non-empty, unique entries no longer than `max`, at most `count` of them. */
const list = (values: readonly string[], max: number, count: number): string[] =>
  [...new Set(values.map((v) => v.trim()).filter((v) => v.length > 0 && v.length <= max))].slice(0, count);
/** Most keywords and exclude keywords a list keeps, as `IndustryProfile` and `LeadSettings` allow. */
const KEYWORDS_MAX = 30;

/** A keyword list as the hub matches it: trimmed, 2–60 characters, unique, at most `KEYWORDS_MAX`. */
export const keywordList = (values: readonly string[]): string[] =>
  [...new Set(values.map((k) => k.trim().replace(/\s+/g, ' ')).filter((k) => k.length >= 2 && k.length <= 60))].slice(0, KEYWORDS_MAX);

/** An exclude list: the same, without single words (one word keeps out too many customers' posts). */
export const excludeList = (values: readonly string[]): string[] => keywordList(values.filter(isExcludeKeyword));

const criteria = Object.fromEntries(['realClient', 'budgetOrDeadline', 'serviceMatch', 'detail'].map((k) => [k, text]));

/**
 * The structured-output format: strict mode on every provider (no length bounds; zod checks them).
 * Models write the fields in this order, the prompt's: the business card first, so a streamed
 * reply shows it while the rest is written.
 */
export const SUGGEST_SCHEMA = {
  type: 'object',
  properties: {
    company: {
      type: 'object',
      properties: { name: text, summary: text, services: { type: 'array', items: text }, area: text, customers: { type: 'array', items: text } },
      required: ['name', 'summary', 'services', 'area', 'customers'],
      additionalProperties: false,
    },
    matchId: { type: ['string', 'null'], description: 'The id of the matching catalog industry, or null.' },
    proposal: {
      anyOf: [
        {
          type: 'object',
          properties: {
            nameVi: text,
            nameEn: text,
            leadDefinition: text,
            scoreCriteria: { type: 'object', properties: criteria, required: Object.keys(criteria), additionalProperties: false },
            defaultKeywords: { type: 'array', items: text },
            defaultExcludeKeywords: { type: 'array', items: text },
            defaultServiceProfile: {
              type: 'object',
              properties: { services: { type: 'array', items: text }, tone: text, notes: text },
              required: ['services', 'tone', 'notes'],
              additionalProperties: false,
            },
          },
          required: ['nameVi', 'nameEn', 'leadDefinition', 'scoreCriteria', 'defaultKeywords', 'defaultExcludeKeywords', 'defaultServiceProfile'],
          additionalProperties: false,
        },
        { type: 'null' },
      ],
    },
    keywords: { type: 'array', items: text },
    excludeKeywords: { type: 'array', items: text },
    customerLanguage: { type: 'string', enum: ['vi', 'en'], description: 'The language the customers write in.' },
    reason: { type: 'string', description: 'One or two sentences, in Vietnamese.' },
    leadSummaryVi: { type: 'string', description: 'Two or three sentences, in Vietnamese, on who the customers are and what they write.' },
    sources: {
      type: 'array',
      items: {
        type: 'object',
        properties: { kind: { type: 'string', enum: [...SUGGESTED_SOURCE_KINDS] }, value: text, why: text },
        required: ['kind', 'value', 'why'],
        additionalProperties: false,
      },
    },
  },
  required: ['company', 'matchId', 'proposal', 'keywords', 'excludeKeywords', 'customerLanguage', 'reason', 'leadSummaryVi', 'sources'],
  additionalProperties: false,
};

/**
 * The general sense of each criterion, kept when the model leaves one empty (small models do on
 * long pages): a blank hint should not cost the member the whole research.
 */
const GENERIC_CRITERIA: Record<string, string> = {
  realClient: 'The author needs the service for themselves or their own business, not as a reseller, a job ad or a competitor.',
  budgetOrDeadline: 'The post states a budget, a price range or a date by which the service is needed.',
  serviceMatch: 'The need is one of the services the business offers.',
  detail: 'The post describes the need concretely: what, where, how much or for whom.',
};
const fillCriteria = (value: unknown): unknown =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).map(([key, text]) => [key, typeof text === 'string' && text.trim() === '' && key in GENERIC_CRITERIA ? GENERIC_CRITERIA[key] : text]),
      )
    : value;

/** A checked reply. A long list is cut rather than refused: the member reviews the profile anyway. */
export const SuggestReply = z.object({
  matchId: z.string().nullable(),
  proposal: z
    .object({
      nameVi: z.string(),
      nameEn: z.string(),
      leadDefinition: z.string(),
      scoreCriteria: z.unknown().transform(fillCriteria),
      defaultKeywords: z.array(z.string()).transform(keywordList),
      // Left out by a small model: none, the operator can add them.
      defaultExcludeKeywords: z.array(z.string()).transform(excludeList).optional(),
      defaultServiceProfile: z.object({ services: z.array(z.string()), tone: z.string(), notes: z.string() }).transform((p) => ({
        ...p,
        services: p.services.map((s) => s.trim()).filter((s) => s.length > 0 && s.length <= 100).slice(0, 20),
      })),
    })
    .pipe(IndustryProfile)
    .nullable(),
  // Left out or empty: the industry's defaults stand in (the suggester fills them).
  keywords: z.array(z.string()).optional().transform((list) => keywordList(list ?? [])),
  excludeKeywords: z.array(z.string()).optional().transform((list) => excludeList(list ?? [])),
  // Left out or unknown: the sources are checked by the keywords' language alone.
  customerLanguage: z.enum(['vi', 'en']).optional().catch(undefined),
  reason: z.string().trim().max(2000).transform((r) => r.slice(0, 500)),
  // Optional on the way in too: a blank or missing one leaves the member the English lead definition.
  leadSummaryVi: z
    .string()
    .optional()
    .transform((s) => s?.trim().slice(0, LEAD_SUMMARY_MAX).trim() || undefined),
  company: z
    .object({ name: z.string(), summary: z.string(), services: z.array(z.string()), area: z.string(), customers: z.array(z.string()) })
    .transform((c) => ({
      name: c.name.trim().slice(0, 120).trim(),
      summary: c.summary.trim().slice(0, 500).trim(),
      services: list(c.services, 100, 10),
      area: c.area.trim().slice(0, 120).trim(),
      customers: list(c.customers, 120, 8),
    }))
    .pipe(CompanyCard),
  // A source the model got wrong is dropped later, one by one; the shape alone is checked here.
  sources: z
    .array(z.object({ kind: z.string(), value: z.string(), why: z.string() }))
    .transform((list) => list.slice(0, SUGGESTED_SOURCES_MAX * 2).map((s) => ({ kind: s.kind, value: s.value.trim().slice(0, SITE_URL_MAX), why: s.why.trim().slice(0, 200).trim() }))),
});
export type SuggestReply = z.infer<typeof SuggestReply>;
