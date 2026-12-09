import { z } from 'zod';
import { LlmError, type CompletionOptions, type JsonCompletion, type LlmClient, type LlmReply } from '../llm-client.ts';
import { endpointOf, postJson, postLines, type HttpProviderOptions } from './http-json.ts';

const Usage = z
  .object({ prompt_tokens: z.number().int().nonnegative().optional(), completion_tokens: z.number().int().nonnegative().optional() })
  .nullable()
  .optional();

const CompletionReply = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable().optional(), refusal: z.string().nullable().optional() }),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .min(1),
  usage: Usage,
});

/** One server-sent event of a streamed completion; the last one may carry only `usage`. */
const CompletionChunk = z.object({
  choices: z
    .array(
      z.object({
        delta: z.object({ content: z.string().nullable().optional(), refusal: z.string().nullable().optional() }).optional(),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .optional(),
  usage: Usage,
});

/** A refusal or a cut reply is about this request: it counts against the post, not the model. */
function checkFinish(refusal: string | null | undefined, finishReason: string | null | undefined): void {
  if (refusal) throw new LlmError('BAD_INPUT', `The model refused: ${refusal.slice(0, 200).toWellFormed()}`);
  if (finishReason === 'length') throw new LlmError('BAD_INPUT', 'The reply was cut at the output token limit');
}

const SCHEMA_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * OpenCode Go refuses a chat without `x-opencode-session` (400 `MissingSessionID`) and routes and
 * caches by it. Calls of one task share their system prompt, so the task names the session.
 */
function sessionHeaders(endpoint: string, task: string): Record<string, string> | undefined {
  const host = new URL(endpoint).hostname;
  return host === 'opencode.ai' || host.endsWith('.opencode.ai') ? { 'x-opencode-session': `hub-${task}` } : undefined;
}

/**
 * `POST {baseUrl}/chat/completions` with a strict JSON-schema `response_format` (OpenAI, vLLM,
 * LM Studio, OpenRouter...). The key, when stored, goes in `Authorization: Bearer`.
 */
export function createOpenAiCompatibleClient(options: HttpProviderOptions): LlmClient {
  const endpoint = endpointOf(options.baseUrl, '/chat/completions');
  return {
    model: options.model,
    async complete(request: JsonCompletion, call?: CompletionOptions): Promise<LlmReply> {
      const name = request.schemaName && SCHEMA_NAME.test(request.schemaName) ? request.schemaName : 'reply';
      const body = {
        model: options.model,
        temperature: 0,
        messages: request.messages,
        response_format: { type: 'json_schema', json_schema: { name, schema: request.schema, strict: true } },
      };
      const http = {
        ...options,
        headers: sessionHeaders(endpoint, name),
        onStatus: (status: number) => (status === 404 ? new LlmError('NEED_SETUP', `No chat completions endpoint or model "${options.model}" (HTTP 404)`) : null),
      };
      const onText = call?.onText;
      if (onText) {
        let text = '';
        let refusal = '';
        let finishReason: string | null = null;
        let usage: z.infer<typeof Usage> = null;
        let finished = false;
        await postLines('The OpenAI-compatible server', endpoint, { ...body, stream: true, stream_options: { include_usage: true } }, http, (line) => {
          if (!line.startsWith('data:')) return; // comments, event names and ids
          const data = line.slice(5).trim();
          if (data === '[DONE]') {
            finished = true;
            return;
          }
          let json: unknown;
          try {
            json = JSON.parse(data);
          } catch {
            throw new LlmError('UPSTREAM_BROKEN', 'The OpenAI-compatible server streamed an event that is not JSON');
          }
          const chunk = CompletionChunk.safeParse(json);
          if (!chunk.success) throw new LlmError('UPSTREAM_BROKEN', 'The OpenAI-compatible server streamed an event of an unknown shape');
          if (chunk.data.usage) usage = chunk.data.usage;
          const choice = chunk.data.choices?.[0];
          if (!choice) return;
          if (choice.delta?.refusal) refusal += choice.delta.refusal;
          if (choice.delta?.content) {
            text += choice.delta.content;
            onText(choice.delta.content);
          }
          if (choice.finish_reason) finishReason = choice.finish_reason;
        });
        checkFinish(refusal, finishReason);
        if (!finished && finishReason === null) throw new LlmError('UPSTREAM_BROKEN', 'The OpenAI-compatible server ended its answer before it was done');
        const counts = usage as z.infer<typeof Usage>;
        return { text, inputTokens: counts?.prompt_tokens ?? null, outputTokens: counts?.completion_tokens ?? null };
      }
      const reply = CompletionReply.safeParse(await postJson('The OpenAI-compatible server', endpoint, body, http));
      if (!reply.success) throw new LlmError('UPSTREAM_BROKEN', 'The OpenAI-compatible reply has no choices');
      const [choice] = reply.data.choices;
      checkFinish(choice!.message.refusal, choice!.finish_reason);
      const text = choice!.message.content;
      if (typeof text !== 'string') throw new LlmError('UPSTREAM_BROKEN', 'The OpenAI-compatible reply has no message content');
      return {
        text,
        inputTokens: reply.data.usage?.prompt_tokens ?? null,
        outputTokens: reply.data.usage?.completion_tokens ?? null,
      };
    },
  };
}
