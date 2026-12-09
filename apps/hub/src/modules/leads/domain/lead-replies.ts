import { z } from 'zod';

// What the lead prompts ask the model for. Each zod schema checks a reply; the JSON schema next
// to it is sent as the structured-output format. The JSON schemas keep to what every provider
// accepts in strict mode (no numeric bounds): zod enforces the [0, 1] range.

const Unit = z.number().min(0).max(1);
const Reason = z.string().trim().min(1).max(500);

const unitProperty = (description: string) => ({ type: 'number', description: `${description} From 0 to 1.` });
const reasonProperty = { type: 'string', description: 'One short sentence.' };

export const DetectReply = z.object({ isLead: z.boolean(), reason: Reason });
export type DetectReply = z.infer<typeof DetectReply>;
export const DETECT_SCHEMA = {
  type: 'object',
  properties: {
    isLead: { type: 'boolean', description: 'The author wants someone to build software for them.' },
    reason: reasonProperty,
  },
  required: ['isLead', 'reason'],
  additionalProperties: false,
};

export const ScoreReply = z.object({
  realClient: Unit,
  budgetOrDeadline: Unit,
  serviceMatch: Unit,
  detail: Unit,
  reason: Reason,
});
export type ScoreReply = z.infer<typeof ScoreReply>;
export const SCORE_SCHEMA = {
  type: 'object',
  properties: {
    realClient: unitProperty('The author needs the work themselves (not an agency, not a job ad).'),
    budgetOrDeadline: unitProperty('The post gives a budget or a deadline.'),
    serviceMatch: unitProperty('The need matches one of the services offered.'),
    detail: unitProperty('The post describes the need concretely.'),
    reason: reasonProperty,
  },
  required: ['realClient', 'budgetOrDeadline', 'serviceMatch', 'detail', 'reason'],
  additionalProperties: false,
};

export const DraftReply = z.object({ text: z.string().trim().min(1).max(2000) });
export type DraftReply = z.infer<typeof DraftReply>;
export const DRAFT_SCHEMA = {
  type: 'object',
  properties: { text: { type: 'string', description: 'The comment to post under the post.' } },
  required: ['text'],
  additionalProperties: false,
};
