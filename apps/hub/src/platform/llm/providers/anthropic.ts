import Anthropic, {
  APIConnectionError,
  APIConnectionTimeoutError,
  AuthenticationError,
  BadRequestError,
  InternalServerError,
  NotFoundError,
  PermissionDeniedError,
  RateLimitError,
} from '@anthropic-ai/sdk';
import { LlmError, type CompletionOptions, type JsonCompletion, type LlmClient, type LlmReply } from '../llm-client.ts';
import { DEFAULT_TIMEOUT_MS } from './http-json.ts';

export interface AnthropicOptions {
  apiKey: string;
  model: string;
  timeoutMs?: number;
  /** Replaces the network (contract tests); the base URL stays the SDK's own. */
  fetch?: typeof fetch;
}

const MAX_TOKENS = 2048;

/**
 * SDK errors by class, never by message text. Anything unknown is passed on unchanged. A 400 or 404
 * means the provider's settings (most often the model name) are wrong for every request, so it is a
 * setup problem; 5xx (529 overloaded included) and a dropped connection are the upstream's state.
 */
export function mapAnthropicError(err: unknown): unknown {
  if (err instanceof AuthenticationError || err instanceof PermissionDeniedError) {
    return new LlmError('NEED_SETUP', `Anthropic refused the API key (HTTP ${err.status})`);
  }
  if (err instanceof NotFoundError || err instanceof BadRequestError) {
    return new LlmError('NEED_SETUP', `Anthropic refused the request, check the model name (HTTP ${err.status})`);
  }
  if (err instanceof RateLimitError) return new LlmError('RATE_LIMITED', 'Anthropic is rate limiting (HTTP 429)');
  // The timeout class extends the connection class, so it is checked first.
  if (err instanceof APIConnectionTimeoutError) return new LlmError('TIMEOUT', 'Anthropic did not answer in time');
  if (err instanceof InternalServerError) return new LlmError('UPSTREAM_BROKEN', `Anthropic answered HTTP ${err.status}`);
  if (err instanceof APIConnectionError) return new LlmError('UPSTREAM_BROKEN', 'Anthropic is unreachable');
  if (err instanceof Anthropic.APIError) return new LlmError('UPSTREAM_BROKEN', `Anthropic refused the request (HTTP ${err.status ?? '?'})`);
  return err;
}

/**
 * The Anthropic Messages API through the official SDK, with structured output
 * (`output_config.format`). No forced tool choice: recent models refuse it with extended output.
 */
export function createAnthropicClient(options: AnthropicOptions): LlmClient {
  const client = new Anthropic({
    apiKey: options.apiKey,
    maxRetries: 0,
    timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  return {
    model: options.model,
    async complete(request: JsonCompletion, call?: CompletionOptions): Promise<LlmReply> {
      const system = request.messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n\n');
      const messages = request.messages.filter((m) => m.role === 'user').map((m) => ({ role: 'user' as const, content: m.content }));
      let message: Anthropic.Message;
      try {
        const params = {
          model: options.model,
          max_tokens: MAX_TOKENS,
          ...(system ? { system } : {}),
          messages,
          output_config: { format: { type: 'json_schema' as const, schema: request.schema }, ...(request.effort ? { effort: request.effort } : {}) },
        };
        const onText = call?.onText;
        if (onText) {
          const stream = client.messages.stream(params);
          stream.on('text', (chunk) => onText(chunk));
          message = await stream.finalMessage();
        } else {
          message = await client.messages.create(params);
        }
      } catch (err) {
        throw mapAnthropicError(err);
      }
      // A refusal or a cut reply is about this request: it counts against the post, not the model.
      if (message.stop_reason === 'refusal') throw new LlmError('BAD_INPUT', 'Anthropic declined to answer this request (refusal)');
      if (message.stop_reason === 'max_tokens') {
        throw new LlmError('BAD_INPUT', `The reply was cut at the ${MAX_TOKENS}-token output limit`);
      }
      const block = message.content.find((b) => b.type === 'text');
      if (!block || block.type !== 'text') throw new LlmError('UPSTREAM_BROKEN', 'Anthropic reply has no text block');
      return { text: block.text, inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens };
    },
  };
}
