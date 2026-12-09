import { IndustryProfile, SourceSuggestion } from '@gomfeed/contracts';
import { z } from 'zod';
import { callModel, zodReply, type RoutedModel } from '../../llm/system.ts';
import { SUGGEST_PROMPT_VERSION, SUGGEST_SCHEMA, SuggestReply, suggestMessages, type CatalogEntry } from './industry-prompt.ts';
import { checkedSources } from './suggested-sources.ts';

// Drafts an industry for the operator's catalog with the prompt a workspace's suggestion uses:
// the operator's description stands in for the business, with no site and no posts. Decorator-free:
// the `hub` CLI runs it.

export type IndustryDraft =
  /** The model named an industry the catalog already has. */
  | { kind: 'match'; match: CatalogEntry; reason: string }
  | { kind: 'proposal'; profile: IndustryProfile; sources: SourceSuggestion[]; reason: string };

export type DraftResult =
  | { ok: true; draft: IndustryDraft; tokens: { input: number; output: number } }
  | { ok: false; code: string; message: string; tokens: { input: number; output: number } };

/** Asks `routed` to match `description` to the catalog or draft a new industry, with the sources it suggests checked. */
export async function draftIndustry(routed: RoutedModel, description: string, catalog: readonly CatalogEntry[]): Promise<DraftResult> {
  const messages = suggestMessages({ site: '', description }, [], catalog);
  const result = await callModel(routed, {
    task: 'suggest_industry',
    promptVersion: SUGGEST_PROMPT_VERSION,
    request: {
      messages: [
        { role: 'system', content: messages.system },
        { role: 'user', content: messages.user },
      ],
      schema: SUGGEST_SCHEMA,
      schemaName: 'industry_suggestion',
    },
    parse: zodReply(SuggestReply),
  });
  const tokens = { input: result.record.inputTokens ?? 0, output: result.record.outputTokens ?? 0 };
  if (!result.ok) return { ok: false, code: result.code, message: result.message, tokens };
  const reply = result.value;
  const match = catalog.find((c) => c.id === reply.matchId);
  if (match) return { ok: true, draft: { kind: 'match', match, reason: reply.reason }, tokens };
  if (!reply.proposal) return { ok: false, code: 'NO_DRAFT', message: 'the model named no known industry and drafted none', tokens };
  const profile = reply.proposal;
  // The catalog serves every workspace: no business's own name to leave out of the searches.
  const sources = checkedSources(reply.sources, { name: '', url: null, services: profile.defaultServiceProfile.services, keywords: profile.defaultKeywords, customerLanguage: reply.customerLanguage });
  return { ok: true, draft: { kind: 'proposal', profile, sources, reason: reply.reason }, tokens };
}

/**
 * A draft as the `hub system industries create` dry run prints it, read back to write it: the
 * operator reviews (and may edit) the very profile and sources that are written. Other fields of
 * the printed draft (the model's reason, the tokens) are ignored.
 */
export const IndustryDraftFile = z.object({ profile: IndustryProfile, sources: z.array(SourceSuggestion) });
export type IndustryDraftFile = z.infer<typeof IndustryDraftFile>;
