import type { IndustryProfile } from '@gomfeed/contracts';
import { z } from 'zod';
import { callModel, zodReply, type RoutedModel } from '../../llm/system.ts';
import { data, excludeList, keywordList, loadTemplate, oneLine } from './industry-prompt.ts';

// Rewrites the keyword lists of an industry already in the catalog, by the same keyword rules the
// suggester writes new ones with. The industry's own text (which a model may have written) goes in
// as fenced data, with the fences' tags removed by `data`.

export const REWRITE_PROMPT_VERSION = 'rewrite_keywords@v1';

/** Buyer keywords and exclude keywords the prompt asks for at most. */
export const REWRITE_KEYWORDS = 15;
export const REWRITE_EXCLUDES = 10;

/** What the rewriter reads of an industry; its service profile as stored (only its services are read). */
export type RewriteInput = Pick<IndustryProfile, 'nameVi' | 'nameEn' | 'leadDefinition' | 'defaultKeywords' | 'defaultExcludeKeywords'> & {
  defaultServiceProfile: unknown;
};

const Services = z.object({ services: z.array(z.string()) });

const listBlock = (values: readonly string[]): string => (values.length === 0 ? '(none)' : values.map((v) => `- ${oneLine(v, 80)}`).join('\n'));

/** The system and user messages for one industry. */
export function rewriteMessages(industry: RewriteInput): { system: string; user: string } {
  const { system, user } = loadTemplate(REWRITE_PROMPT_VERSION);
  const values: Record<string, string> = {
    industry: [
      `Name: ${oneLine(industry.nameVi, 80)} / ${oneLine(industry.nameEn, 80)}`,
      `Lead: ${data(industry.leadDefinition, 1000)}`,
      `Services: ${(Services.safeParse(industry.defaultServiceProfile).data?.services ?? []).map((s) => oneLine(s, 80)).join('; ') || '(none)'}`,
    ].join('\n'),
    keywords: listBlock(industry.defaultKeywords),
    excludeKeywords: listBlock(industry.defaultExcludeKeywords),
  };
  const fill = (part: string) => part.replace(/\{\{\s*(industry|keywords|excludeKeywords)\s*\}\}/g, (_, name: string) => values[name]!);
  return { system: fill(system), user: fill(user) };
}

const strings = { type: 'array', items: { type: 'string' } };

/** The structured-output format, strict on every provider; zod checks the bounds. */
export const REWRITE_SCHEMA = {
  type: 'object',
  properties: { defaultKeywords: strings, defaultExcludeKeywords: strings },
  required: ['defaultKeywords', 'defaultExcludeKeywords'],
  additionalProperties: false,
};

/** The reply, tidied as the hub matches keywords; a reply with no usable buyer keyword is refused. */
export const RewriteReply = z.object({
  defaultKeywords: z
    .array(z.string())
    .transform((list) => keywordList(list).slice(0, REWRITE_KEYWORDS))
    .refine((list) => list.length > 0, 'no usable buyer keyword'),
  defaultExcludeKeywords: z.array(z.string()).transform((list) => excludeList(list).slice(0, REWRITE_EXCLUDES)),
});
export type RewriteReply = z.infer<typeof RewriteReply>;

/** Asks `routed` for the industry's new lists; the call's record (tokens, error) comes back with it. */
export function rewriteKeywords(routed: RoutedModel, industry: RewriteInput) {
  const messages = rewriteMessages(industry);
  return callModel(routed, {
    task: 'suggest_industry',
    promptVersion: REWRITE_PROMPT_VERSION,
    request: {
      messages: [
        { role: 'system', content: messages.system },
        { role: 'user', content: messages.user },
      ],
      schema: REWRITE_SCHEMA,
      schemaName: 'industry_keywords',
    },
    parse: zodReply(RewriteReply),
  });
}
