import { z } from 'zod';

// The two discovery prompts on the hub's model. Each zod schema checks a reply; the JSON schema
// next to it is sent as the structured-output format (no numeric bounds: zod enforces them).

export const GROUP_FIT_PROMPT = 'group-fit@v1';
export const GROUP_QUERIES_PROMPT = 'group-queries@v1';

/** Industries a group from an account feed is scored for at most. */
export const GROUP_FIT_MAX = 2;
/** Posts of the sample a group-fit call reads, and how much of each. */
const FIT_POSTS = 12;
const FIT_POST_CHARS = 400;

export interface FitIndustry {
  id: string;
  nameEn: string;
  leadDefinition: string;
}

export interface Messages {
  system: string;
  user: string;
}

const line = (value: string) => value.replace(/\s+/g, ' ').trim();

/**
 * `group-fit@v1`: which live industries a public group's buyers belong to, from its name and a few
 * posts. Only the industries' shared fields are given: never a workspace's.
 */
export function groupFitMessages(title: string | null, posts: readonly string[], industries: readonly FitIndustry[]): Messages {
  const system = [
    'You sort public Facebook groups by the businesses whose customers post in them.',
    'You are given a group name, sample posts and a list of industries, each with the kind of post that is a lead for it.',
    `Answer the ids of at most ${GROUP_FIT_MAX} industries for which members of this group write such posts (people asking to buy, hire or book).`,
    'A group where sellers advertise, or where nobody asks for the service, fits no industry: answer an empty list.',
    'Use only ids from the list.',
  ].join('\n');
  const user = [
    `Group name: ${title ? line(title) : '(unknown)'}`,
    '',
    'Industries:',
    ...industries.map((i) => `- id ${i.id}: ${line(i.nameEn)}. Lead: ${line(i.leadDefinition)}`),
    '',
    'Sample posts:',
    ...posts.slice(0, FIT_POSTS).map((p, n) => `${n + 1}. ${line(p).slice(0, FIT_POST_CHARS)}`),
  ].join('\n');
  return { system, user };
}

export const GROUP_FIT_SCHEMA = {
  type: 'object',
  properties: {
    industryIds: { type: 'array', items: { type: 'string' }, description: `At most ${GROUP_FIT_MAX} ids from the list.` },
  },
  required: ['industryIds'],
  additionalProperties: false,
};

export const GroupFitReply = z.object({ industryIds: z.array(z.string()) });
export type GroupFitReply = z.infer<typeof GroupFitReply>;

/** The ids of a reply that are in the list, at most GROUP_FIT_MAX, each once. */
export function fitIndustryIds(reply: GroupFitReply, industries: readonly FitIndustry[]): string[] {
  const known = new Set(industries.map((i) => i.id));
  return [...new Set(reply.industryIds.map((id) => id.trim()))].filter((id) => known.has(id)).slice(0, GROUP_FIT_MAX);
}

export interface QueryIndustry {
  nameVi: string;
  leadDefinition: string;
  services: readonly string[];
  keywords: readonly string[];
}

/** Queries a reply may give and a run keeps at most. */
export const GROUP_QUERIES_MIN = 10;
export const GROUP_QUERIES_MAX = 15;

/**
 * `group-queries@v1`: Vietnamese web search queries that find public groups where the industry's
 * buyers ask, phrased from the buyer's side. Only the industry's shared fields are given.
 */
export function groupQueriesMessages(industry: QueryIndustry): Messages {
  const system = [
    'You write web search queries that find public Facebook groups in Vietnam where customers of a business ask for recommendations, reviews or offers.',
    `Write ${GROUP_QUERIES_MIN} to ${GROUP_QUERIES_MAX} short Vietnamese queries (2 to 6 words), each different.`,
    'Phrase them from the buyer\'s side, as the group would be named: review, bóc phốt, hỏi đáp, kinh nghiệm, chia sẻ, cộng đồng, hội, or "cư dân" with a large residential area or city.',
    'Do not write a service name alone, a company name, or words for jobs, recruitment, schools or second-hand sales.',
    'Do not add "facebook" or "group" to the queries.',
  ].join('\n');
  const user = [
    `Industry: ${line(industry.nameVi)}`,
    `A lead is: ${line(industry.leadDefinition)}`,
    `Services: ${industry.services.map(line).join(', ') || '(none)'}`,
    `Keywords: ${industry.keywords.map(line).join(', ') || '(none)'}`,
  ].join('\n');
  return { system, user };
}

export const GROUP_QUERIES_SCHEMA = {
  type: 'object',
  properties: { queries: { type: 'array', items: { type: 'string' }, description: `${GROUP_QUERIES_MIN} to ${GROUP_QUERIES_MAX} queries.` } },
  required: ['queries'],
  additionalProperties: false,
};

export const GroupQueriesReply = z.object({
  queries: z
    .array(z.string())
    .transform((list) => [...new Set(list.map((q) => line(q).toLowerCase()).filter((q) => q.length >= 3 && q.length <= 80))].slice(0, GROUP_QUERIES_MAX)),
});
export type GroupQueriesReply = z.infer<typeof GroupQueriesReply>;
