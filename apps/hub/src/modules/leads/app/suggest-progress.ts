import { CompanyDraft, type SuggestEvent } from '@gomfeed/contracts';
import { parsePartialJson } from '../domain/partial-json.ts';

/** What a suggestion reports while it runs; the route streams it, ending with `done` or `error`. */
export type SuggestProgress = Exclude<SuggestEvent, { type: 'done' | 'error' }>;

/** Draft events come at most this often: each one re-reads the whole reply so far. */
export const DRAFT_EVERY_MS = 250;

const str = (value: unknown, max: number): string | undefined => (typeof value === 'string' ? value.trim().slice(0, max).trim() : undefined);
const strs = (value: unknown, max: number, count: number): string[] | undefined =>
  Array.isArray(value)
    ? value
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.trim().slice(0, max).trim())
        .filter((v) => v.length > 0)
        .slice(0, count)
    : undefined;

/**
 * The business card and the stage as far as the reply is written, or null before the card starts.
 * Fields are cut to what the contract keeps; the final reply is checked on its own.
 */
export function draftOf(partial: unknown): Extract<SuggestProgress, { type: 'draft' }> | null {
  if (partial === null || typeof partial !== 'object' || Array.isArray(partial)) return null;
  const reply = partial as Record<string, unknown>;
  const card = reply.company;
  if (card === null || typeof card !== 'object' || Array.isArray(card)) return null;
  const c = card as Record<string, unknown>;
  const company = CompanyDraft.safeParse(
    Object.fromEntries(
      Object.entries({
        name: str(c.name, 120),
        summary: str(c.summary, 500),
        services: strs(c.services, 100, 10),
        area: str(c.area, 120),
        customers: strs(c.customers, 120, 8),
      }).filter(([, v]) => v !== undefined),
    ),
  );
  if (!company.success) return null;
  const stage = 'sources' in reply ? 'sources' : 'matchId' in reply || 'proposal' in reply || 'reason' in reply ? 'industry' : 'company';
  return { type: 'draft', stage, company: company.data };
}

/**
 * An `onText` for the model call that reports the draft as the reply grows: when it changed, and
 * no more often than `everyMs`. Never throws, so a bad chunk cannot break the call.
 */
export function draftReporter(report: (event: SuggestProgress) => void, everyMs = DRAFT_EVERY_MS, now: () => number = Date.now): (chunk: string) => void {
  let text = '';
  let last = '';
  let lastAt = Number.NEGATIVE_INFINITY;
  return (chunk) => {
    text += chunk;
    if (now() - lastAt < everyMs) return;
    try {
      const draft = draftOf(parsePartialJson(text));
      if (!draft) return;
      const key = JSON.stringify(draft);
      if (key === last) return;
      last = key;
      lastAt = now();
      report(draft);
    } catch {
      // A draft is a preview only; the reply is read in full when it ends.
    }
  };
}
