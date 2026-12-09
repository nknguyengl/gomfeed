import { readFileSync } from 'node:fs';
import type { IndustryProfile, LeadLanguage, ServiceProfile } from '@gomfeed/contracts';
import type { JsonCompletion } from '../../../platform/llm/llm-client.ts';
import type { LlmCallTask, ReplyParser } from '../../llm/system.ts';
import { zodReply } from '../../llm/system.ts';
import {
  DETECT_SCHEMA,
  DetectReply,
  DRAFT_SCHEMA,
  DraftReply,
  SCORE_SCHEMA,
  ScoreReply,
} from '../domain/lead-replies.ts';
import { INDUSTRY_PLACEHOLDERS, notLeadsBlock, parseTemplate, renderPrompt, type NotLeadExample, type PromptTemplate } from '../domain/prompt-template.ts';

// Nest-free: the `hub eval leads` command builds the same calls as the pipeline.

export type LeadTask = 'detect' | 'score' | 'draft';

/** `detect@v1`: a task and a version number; the template is `prompts/<version>.md` next to this module. */
const VERSION = /^(detect|score|draft)@v[1-9]\d*$/;

export function isPromptVersion(value: string): boolean {
  return VERSION.test(value);
}

const cache = new Map<string, PromptTemplate>();

/** The template of `version`, read once (the `.md` files ship next to the code in `dist`). */
export function loadPrompt(version: string): PromptTemplate {
  if (!VERSION.test(version)) throw new Error(`not a lead prompt version: ${version}`);
  const cached = cache.get(version);
  if (cached) return cached;
  const source = readFileSync(new URL(`../prompts/${version}.md`, import.meta.url), 'utf8');
  const template = parseTemplate(version, source);
  cache.set(version, template);
  return template;
}

/** Versions the pipeline uses now; a new version is a new file and a change here. */
export const CURRENT_PROMPTS: Readonly<Record<LeadTask, string>> = { detect: 'detect@v5', score: 'score@v4', draft: 'draft@v4' };

/** What the lead prompts read of the workspace's industry. */
export type PromptIndustry = Pick<IndustryProfile, 'nameEn' | 'leadDefinition' | 'scoreCriteria'>;

/** Whether `version` reads the industry profile (every current prompt does; the v1 prompts do not). */
export function needsIndustry(version: string): boolean {
  const { uses } = loadPrompt(version);
  return INDUSTRY_PLACEHOLDERS.some((p) => uses.has(p));
}

const line = (value: string) => value.replace(/\s+/g, ' ').trim();

function criteriaList(criteria: IndustryProfile['scoreCriteria']): string {
  return (Object.entries(criteria) as [string, string][]).map(([key, meaning]) => `- \`${key}\`: ${line(meaning)}`).join('\n');
}

/** The post a prompt is about. */
export interface PromptPost {
  text: string;
  author: string | null;
  channel: string;
}

export interface LeadCall<T> {
  task: LlmCallTask;
  promptVersion: string;
  request: JsonCompletion;
  parse: ReplyParser<T>;
}

/** The call context: what the workspace sells and, for the current prompts, its industry. */
export interface PromptContext {
  profile: ServiceProfile;
  industry: PromptIndustry | null;
  /** The language the reasons are written in; Vietnamese when left out. */
  language?: LeadLanguage;
  /** Posts the owner marked "not a lead", newest first; only the detect prompt reads them. None when left out. */
  notLeads?: readonly NotLeadExample[];
}

/** How a prompt names each language the reasons can be written in. */
const LANGUAGE_NAMES: Readonly<Record<LeadLanguage, string>> = { vi: 'Vietnamese', en: 'English' };

function request(
  template: PromptTemplate,
  post: PromptPost,
  { profile, industry, language = 'vi', notLeads = [] }: PromptContext,
  schema: Record<string, unknown>,
  schemaName: string,
  effort: JsonCompletion['effort'],
): JsonCompletion {
  if (!industry && INDUSTRY_PLACEHOLDERS.some((p) => template.uses.has(p))) {
    throw new Error(`${template.version} needs an industry profile`);
  }
  const { system, user } = renderPrompt(template, {
    services: profile.services.join(', ') || '(see the industry profile)',
    tone: profile.tone,
    notes: profile.notes || '(none)',
    area: line(profile.area) || '(anywhere)',
    post: post.text,
    author: post.author ?? '(unknown)',
    channel: post.channel,
    industry: industry ? line(industry.nameEn) : '(none)',
    leadDefinition: industry ? line(industry.leadDefinition) : '(none)',
    scoreCriteria: industry ? criteriaList(industry.scoreCriteria) : '(none)',
    language: LANGUAGE_NAMES[language],
    notLeads: notLeadsBlock(notLeads),
  });
  return {
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    schema,
    schemaName,
    ...(effort ? { effort } : {}),
  };
}

export function detectCall(post: PromptPost, context: PromptContext, version = CURRENT_PROMPTS.detect): LeadCall<DetectReply> {
  const template = loadPrompt(version);
  return { task: 'detect', promptVersion: version, request: request(template, post, context, DETECT_SCHEMA, 'lead_detection', 'low'), parse: zodReply(DetectReply) };
}

export function scoreCall(post: PromptPost, context: PromptContext, version = CURRENT_PROMPTS.score): LeadCall<ScoreReply> {
  const template = loadPrompt(version);
  return { task: 'score', promptVersion: version, request: request(template, post, context, SCORE_SCHEMA, 'lead_score', 'low'), parse: zodReply(ScoreReply) };
}

/** A draft is written text, not a verdict: the provider's default effort, not `low`. */
export function draftCall(post: PromptPost, context: PromptContext, version = CURRENT_PROMPTS.draft): LeadCall<DraftReply> {
  const template = loadPrompt(version);
  return { task: 'draft', promptVersion: version, request: request(template, post, context, DRAFT_SCHEMA, 'lead_draft', undefined), parse: zodReply(DraftReply) };
}
