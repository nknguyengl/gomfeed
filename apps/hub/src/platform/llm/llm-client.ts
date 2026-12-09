import type { ErrorCode } from '@gomfeed/contracts';

/** One chat turn of a JSON-mode completion. */
export interface LlmMessage {
  role: 'system' | 'user';
  content: string;
}

export interface JsonCompletion {
  messages: readonly LlmMessage[];
  /** JSON schema the reply must follow (constrained decoding where the provider supports it). */
  schema: Record<string, unknown>;
  /** Name of the schema for providers that want one (`[a-zA-Z0-9_-]`); defaults to `reply`. */
  schemaName?: string;
  /**
   * `low`: a short, mechanical answer (a verdict, scores), so providers that support it may think
   * less. Unset: the provider's default effort.
   */
  effort?: 'low';
}

/** The raw reply text (the caller parses and validates it) and the token counts when the provider reports them. */
export interface LlmReply {
  text: string;
  inputTokens: number | null;
  outputTokens: number | null;
}

/** How one call is made. */
export interface CompletionOptions {
  /**
   * Gets the reply text as the model writes it, one chunk at a time (all chunks together are the
   * reply). The provider streams its answer only when this is set; the result is the same.
   */
  onText?: (chunk: string) => void;
}

/** A language model that answers with JSON. `complete` resolves to the reply or throws `LlmError`. */
export interface LlmClient {
  readonly model: string;
  complete(request: JsonCompletion, options?: CompletionOptions): Promise<LlmReply>;
}

/**
 * How a failed call is handled by a batch:
 * - `BAD_INPUT` (the reply did not match the schema, the model refused, or the reply was cut at the
 *   output limit) is this request's fault: it counts as a failed attempt and the batch goes on.
 * - `TIMEOUT` counts against the request too (a post may be too long for the model), and stops the
 *   batch, since the next posts would likely wait as long.
 * - Anything else (`NEED_SETUP`, `RATE_LIMITED`, `UPSTREAM_BROKEN`, an unreachable server) is the
 *   model's or the network's state: no attempt is counted and the batch stops until the next pass.
 */
export function failureHandling(code: ErrorCode): { countsAgainstEntry: boolean; stopsBatch: boolean } {
  return { countsAgainstEntry: code === 'BAD_INPUT' || code === 'TIMEOUT', stopsBatch: code !== 'BAD_INPUT' };
}

/** A failed model call; see `failureHandling` for what each code means to a batch. */
export class LlmError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'LlmError';
    this.code = code;
  }
}
