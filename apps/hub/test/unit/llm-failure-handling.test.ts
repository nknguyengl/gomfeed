import { CreateLlmProviderInput, type ErrorCode } from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { callModel, zodReply, type RoutedModel } from '../../src/modules/llm/index.ts';
import { OUTPUT_MAX_CHARS } from '../../src/modules/llm/app/model-call.ts';
import { failureHandling, LlmError, type JsonCompletion, type LlmClient } from '../../src/platform/llm/llm-client.ts';

const request: JsonCompletion = {
  messages: [{ role: 'user', content: 'x' }],
  schema: { type: 'object' },
  schemaName: 'test',
};

const routedTo = (target: LlmClient): RoutedModel => ({ providerId: null, model: 'test-model', client: target });
const client = (complete: LlmClient['complete']): LlmClient => ({ model: 'test-model', complete });
const failing = (code: ErrorCode): LlmClient => client(() => Promise.reject(new LlmError(code, `scripted ${code}`)));
const call = (target: LlmClient) => callModel(routedTo(target), { task: 'detect', promptVersion: 'detect@v1', request, parse: zodReply(z.object({ isLead: z.boolean() })) });

describe('failureHandling', () => {
  it('counts only a failure about the entry itself, and stops the batch on anything about the provider', () => {
    expect(failureHandling('BAD_INPUT')).toEqual({ countsAgainstEntry: true, stopsBatch: false });
    // A post too long for the model counts, but the next posts would likely wait as long.
    expect(failureHandling('TIMEOUT')).toEqual({ countsAgainstEntry: true, stopsBatch: true });
    for (const code of ['RATE_LIMITED', 'UPSTREAM_BROKEN', 'NEED_SETUP'] as const) {
      expect(failureHandling(code)).toEqual({ countsAgainstEntry: false, stopsBatch: true });
    }
  });
});

describe('callModel', () => {
  it('treats a reply that does not match the schema as the entry failing', async () => {
    const result = await call(client(() => Promise.resolve({ text: '{"lead":1}', inputTokens: 3, outputTokens: 2 })));
    expect(result).toMatchObject({ ok: false, code: 'BAD_INPUT', countsAgainstEntry: true, stopsBatch: false, record: { ok: false, errorCode: 'BAD_INPUT', output: '{"lead":1}' } });
  });

  it('classifies provider errors without counting them against the entry', async () => {
    for (const code of ['RATE_LIMITED', 'UPSTREAM_BROKEN', 'NEED_SETUP'] as const) {
      expect(await call(failing(code))).toMatchObject({ ok: false, code, countsAgainstEntry: false, stopsBatch: true, record: { errorCode: code } });
    }
    expect(await call(failing('TIMEOUT'))).toMatchObject({ ok: false, countsAgainstEntry: true, stopsBatch: true });
    expect(await call(failing('BAD_INPUT'))).toMatchObject({ ok: false, countsAgainstEntry: true, stopsBatch: false });
  });

  it('lets an error that is not an LlmError propagate', async () => {
    await expect(call(client(() => Promise.reject(new TypeError('bug'))))).rejects.toThrow(TypeError);
  });

  it('records a cut output that stays well-formed at an emoji', async () => {
    const text = `${'x'.repeat(OUTPUT_MAX_CHARS - 1)}😀`;
    const result = await call(client(() => Promise.resolve({ text, inputTokens: 1, outputTokens: 1 })));
    expect(result.record.output).toBe(`${'x'.repeat(OUTPUT_MAX_CHARS - 1)}\uFFFD`);
    // Still the parser's call: the reply itself is not JSON.
    expect(result).toMatchObject({ ok: false, code: 'BAD_INPUT' });
  });

  it('returns the parsed value on success', async () => {
    const result = await call(client(() => Promise.resolve({ text: '{"isLead":true}', inputTokens: 3, outputTokens: 2 })));
    expect(result).toMatchObject({ ok: true, value: { isLead: true }, record: { ok: true, errorCode: null, inputTokens: 3 } });
  });
});

describe('provider base URL', () => {
  const input = (baseUrl: string) => ({ kind: 'openai_compatible', name: 'vLLM', baseUrl, model: 'm' });

  it('keeps a path and refuses a query, a fragment or credentials', () => {
    expect(CreateLlmProviderInput.safeParse(input('https://h.example/proxy/v1')).success).toBe(true);
    for (const url of ['https://h.example/v1?api-version=1', 'https://h.example/v1#x', 'https://u:p@h.example/v1', 'ftp://h.example']) {
      expect(CreateLlmProviderInput.safeParse(input(url)).success).toBe(false);
    }
  });
});
