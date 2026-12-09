import { z } from 'zod';
import { LlmError, type CompletionOptions, type JsonCompletion, type LlmClient, type LlmReply } from '../llm-client.ts';
import { endpointOf, postJson, postLines, type HttpProviderOptions } from './http-json.ts';

const ChatReply = z.object({
  message: z.object({ content: z.string() }),
  prompt_eval_count: z.number().int().nonnegative().optional(),
  eval_count: z.number().int().nonnegative().optional(),
});

/** One line of a streamed answer: a piece of the message, the counts on the last (`done`) line. */
const ChatChunk = ChatReply.extend({ done: z.boolean().optional() });

/** The most entries Ollama may write in one list; the hub's checks keep fewer. */
export const OLLAMA_LIST_MAX = 30;

/**
 * The schema with every list bounded. Small local models at temperature 0 can repeat list entries
 * until the timeout (qwen2.5:7b on a real page: "in 3d", "in nội thất", ... for 3,000 tokens);
 * Ollama's grammar honours `maxItems`, so the list ends and the rest of the answer is written.
 * Hosted providers get the schema as is: their strict modes do not all accept the bound.
 */
export function boundLists(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(boundLists);
  if (schema === null || typeof schema !== 'object') return schema;
  const bounded = Object.fromEntries(Object.entries(schema).map(([key, value]) => [key, boundLists(value)]));
  return bounded.type === 'array' && bounded.maxItems === undefined ? { ...bounded, maxItems: OLLAMA_LIST_MAX } : bounded;
}

/** Ollama `/api/chat` with `format` set to the JSON schema (lists bounded) and temperature 0 (repeatable answers). */
export function createOllamaClient(options: HttpProviderOptions): LlmClient {
  const endpoint = endpointOf(options.baseUrl, '/api/chat');
  const http = {
    ...options,
    onStatus: (status: number) => (status === 404 ? new LlmError('NEED_SETUP', `Ollama has no model "${options.model}" (ollama pull ${options.model})`) : null),
  };
  return {
    model: options.model,
    async complete(request: JsonCompletion, call?: CompletionOptions): Promise<LlmReply> {
      const format = boundLists(request.schema);
      const body = (stream: boolean) => ({ model: options.model, stream, format, options: { temperature: 0 }, messages: request.messages });
      const onText = call?.onText;
      if (onText) {
        let text = '';
        let done: z.infer<typeof ChatChunk> | null = null;
        await postLines('Ollama', endpoint, body(true), http, (line) => {
          let json: unknown;
          try {
            json = JSON.parse(line);
          } catch {
            throw new LlmError('UPSTREAM_BROKEN', 'Ollama streamed a line that is not JSON');
          }
          const chunk = ChatChunk.safeParse(json);
          if (!chunk.success) throw new LlmError('UPSTREAM_BROKEN', 'Ollama streamed a line with no message content');
          if (chunk.data.message.content) {
            text += chunk.data.message.content;
            onText(chunk.data.message.content);
          }
          if (chunk.data.done) done = chunk.data;
        });
        const last = done as z.infer<typeof ChatChunk> | null;
        if (!last) throw new LlmError('UPSTREAM_BROKEN', 'Ollama ended its answer before it was done');
        return { text, inputTokens: last.prompt_eval_count ?? null, outputTokens: last.eval_count ?? null };
      }
      const reply = ChatReply.safeParse(await postJson('Ollama', endpoint, body(false), http));
      if (!reply.success) throw new LlmError('UPSTREAM_BROKEN', 'Ollama reply has no message content');
      return {
        text: reply.data.message.content,
        inputTokens: reply.data.prompt_eval_count ?? null,
        outputTokens: reply.data.eval_count ?? null,
      };
    },
  };
}
