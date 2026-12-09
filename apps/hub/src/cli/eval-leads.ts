import { readFile } from 'node:fs/promises';
import { DEFAULT_SERVICE_PROFILE, IndustryProfile } from '@gomfeed/contracts';
import { z } from 'zod';
import { callModel, type LlmCallRecord, type RoutedModel } from '../modules/llm/system.ts';
import { detectCall, evalMetrics, type EvalMetrics, type NotLeadExample, type PromptIndustry, type PromptPost } from '../modules/leads/system.ts';

/**
 * `hub eval leads`: runs the detect prompt over a labelled JSONL file and reports how well the
 * model finds leads. One line per post: `{"text": "...", "author": "...", "channel": "facebook",
 * "label": true}`. The current prompts read an industry profile: a JSON file shaped like
 * `IndustryProfile` (`--industry`). Nothing is written to the database; the tokens the provider
 * reports are summed so a run can be priced. `--not-leads` gives the detect prompt examples of posts
 * an owner marked "not a lead" (`{"text": "...", "reason": "..."}` per line), as the pipeline does.
 */

/** A labelled file that cannot be read: printed as is, exit 1. */
export class EvalFileError extends Error {}

const Line = z.strictObject({
  text: z.string().min(1),
  author: z.string().nullish(),
  channel: z.string().trim().min(1).max(40),
  label: z.boolean(),
});

export interface LabelledPost {
  post: PromptPost;
  label: boolean;
}

/** Parses the JSONL text; blank lines are skipped, anything else that is not a valid line fails with its number. */
export function parseLabelledPosts(source: string): LabelledPost[] {
  const posts: LabelledPost[] = [];
  const lines = source.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    if (!raw.trim()) continue;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new EvalFileError(`line ${index + 1}: not JSON`);
    }
    const parsed = Line.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new EvalFileError(`line ${index + 1}: ${issue ? `${issue.path.join('.') || '(line)'}: ${issue.message}` : 'invalid'}`);
    }
    posts.push({ post: { text: parsed.data.text, author: parsed.data.author ?? null, channel: parsed.data.channel }, label: parsed.data.label });
  }
  if (posts.length === 0) throw new EvalFileError('the file has no labelled posts');
  return posts;
}

export async function readLabelledPosts(file: string): Promise<LabelledPost[]> {
  let source: string;
  try {
    source = await readFile(file, 'utf8');
  } catch (err) {
    throw new EvalFileError(`cannot read ${file}: ${(err as NodeJS.ErrnoException).code ?? 'error'}`);
  }
  return parseLabelledPosts(source);
}

const NotLeadLine = z.strictObject({ text: z.string().min(1), reason: z.string().nullish() });

/** Parses the `--not-leads` JSONL text; blank lines are skipped, a bad line fails with its number. */
export function parseNotLeads(source: string): NotLeadExample[] {
  const examples: NotLeadExample[] = [];
  for (const [index, raw] of source.split(/\r?\n/).entries()) {
    if (!raw.trim()) continue;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new EvalFileError(`not-leads line ${index + 1}: not JSON`);
    }
    const parsed = NotLeadLine.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new EvalFileError(`not-leads line ${index + 1}: ${issue ? `${issue.path.join('.') || '(line)'}: ${issue.message}` : 'invalid'}`);
    }
    examples.push({ text: parsed.data.text, reason: parsed.data.reason ?? null });
  }
  return examples;
}

export async function readNotLeads(file: string): Promise<NotLeadExample[]> {
  let source: string;
  try {
    source = await readFile(file, 'utf8');
  } catch (err) {
    throw new EvalFileError(`cannot read ${file}: ${(err as NodeJS.ErrnoException).code ?? 'error'}`);
  }
  return parseNotLeads(source);
}

/** The industry profile file of `--industry`; its default service profile stands for the workspace's. */
export async function readIndustryProfile<T = IndustryProfile>(file: string, schema: z.ZodType<T> = IndustryProfile as unknown as z.ZodType<T>): Promise<T> {
  let source: string;
  try {
    source = await readFile(file, 'utf8');
  } catch (err) {
    throw new EvalFileError(`cannot read ${file}: ${(err as NodeJS.ErrnoException).code ?? 'error'}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(source);
  } catch {
    throw new EvalFileError(`${file}: not JSON`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new EvalFileError(`${file}: ${issue ? `${issue.path.join('.') || '(file)'}: ${issue.message}` : 'not an industry profile'}`);
  }
  return parsed.data;
}

/** Tokens of every call the run made, as the provider reported them. */
export interface EvalUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** Calls whose provider reported no token counts (a failed call, or a server that omits them). */
  unreported: number;
}

/** Adds up the token counts of `records`; a count the provider left out adds nothing. */
export function sumUsage(records: readonly Pick<LlmCallRecord, 'inputTokens' | 'outputTokens'>[]): EvalUsage {
  const usage: EvalUsage = { calls: records.length, inputTokens: 0, outputTokens: 0, unreported: 0 };
  for (const r of records) {
    if (r.inputTokens === null && r.outputTokens === null) usage.unreported++;
    usage.inputTokens += r.inputTokens ?? 0;
    usage.outputTokens += r.outputTokens ?? 0;
  }
  return usage;
}

export interface EvalReport {
  metrics: EvalMetrics;
  usage: EvalUsage;
  /** Posts whose reply could not be used (not counted in the metrics). */
  errors: { line: number; code: string; message: string }[];
  /** Set when the model became unusable and the run stopped early. */
  aborted: { code: string; message: string } | null;
}

/** Asks `routed` about every post with the detect prompt `promptVersion`. */
export async function evalLeads(
  posts: readonly LabelledPost[],
  routed: RoutedModel,
  options: { promptVersion: string; industry?: IndustryProfile; notLeads?: readonly NotLeadExample[]; onProgress?: (done: number) => void },
): Promise<EvalReport> {
  const pairs: { predicted: boolean; actual: boolean }[] = [];
  const errors: EvalReport['errors'] = [];
  const records: LlmCallRecord[] = [];
  let aborted: EvalReport['aborted'] = null;
  const industry: PromptIndustry | null = options.industry ?? null;
  // A prompt without `{{notLeads}}` (before detect@v5) ignores the examples.
  const context = { profile: options.industry?.defaultServiceProfile ?? DEFAULT_SERVICE_PROFILE, industry, notLeads: options.notLeads ?? [] };
  for (const [index, { post, label }] of posts.entries()) {
    const result = await callModel(routed, detectCall(post, context, options.promptVersion));
    records.push(result.record);
    if (result.ok) pairs.push({ predicted: result.value.isLead, actual: label });
    else if (result.stopsBatch) {
      aborted = { code: result.code, message: result.message };
      break;
    } else errors.push({ line: index + 1, code: result.code, message: result.message });
    options.onProgress?.(index + 1);
  }
  return { metrics: evalMetrics(pairs), usage: sumUsage(records), errors, aborted };
}

const pct = (value: number): string => value.toFixed(3);

/** Totals, and per-call averages over the calls that reported tokens. */
function usageLine(u: EvalUsage): string {
  const reported = u.calls - u.unreported;
  const average = (total: number) => (reported > 0 ? (total / reported).toFixed(1) : '-');
  const line = `tokens: input ${u.inputTokens}  output ${u.outputTokens}  calls ${u.calls}  per call: input ${average(u.inputTokens)}  output ${average(u.outputTokens)}`;
  return u.unreported > 0 ? `${line}  (${u.unreported} calls reported no tokens)` : line;
}

/** The report as printed by the command. */
export function formatEvalReport(report: EvalReport, header: { model: string; promptVersion: string; posts: number }): string[] {
  const m = report.metrics;
  const lines = [
    `model: ${header.model}  prompt: ${header.promptVersion}  posts: ${header.posts}  answered: ${m.truePositive + m.falsePositive + m.trueNegative + m.falseNegative}  errors: ${report.errors.length}`,
    `precision: ${pct(m.precision)}  recall: ${pct(m.recall)}  f1: ${pct(m.f1)}`,
    usageLine(report.usage),
    '',
    '                 predicted lead   predicted not',
    `actual lead      ${String(m.truePositive).padStart(14)}   ${String(m.falseNegative).padStart(13)}`,
    `actual not       ${String(m.falsePositive).padStart(14)}   ${String(m.trueNegative).padStart(13)}`,
  ];
  for (const e of report.errors) lines.push(`line ${e.line}: ${e.code} ${e.message}`);
  if (report.aborted) lines.push(`stopped early: ${report.aborted.code} ${report.aborted.message}`);
  return lines;
}
