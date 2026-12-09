import type { LlmProviderKind } from '@gomfeed/contracts';
import { LlmError, type LlmClient } from '../llm-client.ts';
import type { UrlGuard } from '../ssrf-guard.ts';
import { createAnthropicClient } from './anthropic.ts';
import { createOllamaClient } from './ollama.ts';
import { createOpenAiCompatibleClient } from './openai-compatible.ts';

export { createAnthropicClient } from './anthropic.ts';
export { createOllamaClient } from './ollama.ts';
export { createOpenAiCompatibleClient } from './openai-compatible.ts';

export interface ProviderSpec {
  kind: LlmProviderKind;
  baseUrl: string | null;
  model: string;
  apiKey: string | null;
}

/** A client for a stored provider; HTTP providers check their URL with `guard` before every call. */
export function createProviderClient(spec: ProviderSpec, options: { guard: UrlGuard; fetch?: typeof fetch; timeoutMs?: number }): LlmClient {
  if (spec.kind === 'anthropic') {
    if (!spec.apiKey) throw new LlmError('NEED_SETUP', 'The Anthropic provider has no API key');
    return createAnthropicClient({ apiKey: spec.apiKey, model: spec.model, fetch: options.fetch, timeoutMs: options.timeoutMs });
  }
  if (!spec.baseUrl) throw new LlmError('NEED_SETUP', `The ${spec.kind} provider has no base URL`);
  const http = { baseUrl: spec.baseUrl, model: spec.model, apiKey: spec.apiKey, guard: options.guard, fetch: options.fetch, timeoutMs: options.timeoutMs };
  return spec.kind === 'ollama' ? createOllamaClient(http) : createOpenAiCompatibleClient(http);
}
