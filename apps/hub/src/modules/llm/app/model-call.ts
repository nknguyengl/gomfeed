import { createHash } from 'node:crypto';
import type { ErrorCode } from '@gomfeed/contracts';
import type { z } from 'zod';
import type { Tx } from '../../../platform/db/with-tenant.ts';
import { failureHandling, LlmError, type JsonCompletion, type LlmClient } from '../../../platform/llm/llm-client.ts';
import { llmCalls } from '../schema.ts';

/** Longest reply kept in `llm_calls.output`. */
export const OUTPUT_MAX_CHARS = 4000;

/** `llm_calls.task`: a routed task, or the admin's connection test; `pool_llm_calls.task` also takes the free public tool's calls. */
export type LlmCallTask = 'classify' | 'detect' | 'score' | 'draft' | 'suggest_industry' | 'test';

/** The model a task uses in one workspace: a provider it configured, or the hub's default (`providerId` null). */
export interface RoutedModel {
  providerId: string | null;
  model: string;
  client: LlmClient;
}

/** One row of `llm_calls`, built outside any transaction and written with the outcome. */
export interface LlmCallRecord {
  task: LlmCallTask;
  providerId: string | null;
  model: string;
  promptVersion: string;
  inputSha256: string;
  output: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number;
  ok: boolean;
  errorCode: ErrorCode | null;
}

/** How a reply is read: `value` when it is usable, `error` (why not) otherwise. */
export type ReplyParser<T> = (text: string) => { value: T } | { error: string };

export type ModelCallResult<T> =
  | { ok: true; value: T; record: LlmCallRecord }
  /** `countsAgainstEntry` and `stopsBatch`: see `failureHandling`. */
  | { ok: false; code: ErrorCode; message: string; countsAgainstEntry: boolean; stopsBatch: boolean; record: LlmCallRecord };

/** A parser for JSON replies checked by a zod schema; the error names the first mismatches. */
export function zodReply<T>(schema: z.ZodType<T>): ReplyParser<T> {
  return (text) => {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { error: 'the reply is not JSON' };
    }
    const parsed = schema.safeParse(json);
    if (parsed.success) return { value: parsed.data };
    const issues = parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    return { error: `the reply does not match the schema (${issues.join('; ')})` };
  };
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/**
 * One model call, never inside a transaction. A failed call (`LlmError`) and a reply that does not
 * parse are both results, not throws, so the caller can record them and keep the item's state;
 * a reply that does not parse is `BAD_INPUT`. Any other error is a bug and propagates.
 */
export async function callModel<T>(
  routed: RoutedModel,
  call: {
    task: LlmCallTask;
    promptVersion: string;
    request: JsonCompletion;
    parse: ReplyParser<T>;
    /** The reply text as the model writes it, where the provider streams (see `CompletionOptions`). */
    onText?: (chunk: string) => void;
  },
): Promise<ModelCallResult<T>> {
  const started = performance.now();
  const record: LlmCallRecord = {
    task: call.task,
    providerId: routed.providerId,
    model: routed.model,
    promptVersion: call.promptVersion,
    inputSha256: sha256(JSON.stringify({ messages: call.request.messages, schema: call.request.schema })),
    output: null,
    inputTokens: null,
    outputTokens: null,
    latencyMs: 0,
    ok: false,
    errorCode: null,
  };
  const elapsed = () => Math.max(0, Math.round(performance.now() - started));
  try {
    const reply = await routed.client.complete(call.request, call.onText ? { onText: call.onText } : undefined);
    record.latencyMs = elapsed();
    record.output = reply.text.slice(0, OUTPUT_MAX_CHARS).toWellFormed();
    record.inputTokens = reply.inputTokens;
    record.outputTokens = reply.outputTokens;
    const parsed = call.parse(reply.text);
    if ('error' in parsed) {
      record.errorCode = 'BAD_INPUT';
      return { ok: false, code: 'BAD_INPUT', message: `${call.promptVersion}: ${parsed.error}`, ...failureHandling('BAD_INPUT'), record };
    }
    record.ok = true;
    return { ok: true, value: parsed.value, record };
  } catch (err) {
    if (!(err instanceof LlmError)) throw err;
    record.latencyMs = elapsed();
    record.errorCode = err.code;
    return { ok: false, code: err.code, message: err.message, ...failureHandling(err.code), record };
  }
}

/** Appends the calls to `llm_calls` in the caller's tenant transaction. */
export async function recordLlmCalls(tx: Tx, workspaceId: string, records: readonly LlmCallRecord[]): Promise<void> {
  if (records.length === 0) return;
  await tx.insert(llmCalls).values(records.map((r) => ({ ...r, workspaceId })));
}
