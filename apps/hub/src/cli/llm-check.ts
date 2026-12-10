// `hub llm check`: one real call to the hub's own model, so an operator (or the desktop app) learns
// whether the key and the address work before the hub depends on them. Nothing reachable from here
// may import Nest.
import { ConfigError, loadLlmCheckConfig, type Env, type HubLlmConfig, type LlmCheckConfig } from '../platform/config.ts';
import { LlmError, type JsonCompletion } from '../platform/llm/llm-client.ts';
import { createProviderClient } from '../platform/llm/providers/index.ts';
import { createUrlGuard, UnsafeUrlError, type UrlGuard } from '../platform/llm/ssrf-guard.ts';

/**
 * Why a check failed:
 * - `AUTH`: the provider refused the key (HTTP 401 or 403).
 * - `BLOCKED`: the URL guard refused the base URL.
 * - `TIMEOUT`: no complete answer within the time limit.
 * - `UNREACHABLE`: the connection could not be made (DNS, refused, TLS).
 * - `CONFIG`: the `HUB_LLM_*` settings are missing or invalid.
 * - `FAILED`: anything else (unknown model, rate limit, server error, redirect).
 */
export type LlmCheckCode = 'AUTH' | 'BLOCKED' | 'TIMEOUT' | 'UNREACHABLE' | 'CONFIG' | 'FAILED';

export type LlmCheckResult = { ok: true } | { ok: false; code: LlmCheckCode };

/** Below the 20 seconds the desktop app waits before it stops the command. */
export const LLM_CHECK_TIMEOUT_MS = 15_000;

export interface LlmCheckOptions {
  timeoutMs?: number;
  /** Replaces the network (tests). */
  fetch?: typeof fetch;
  /** Replaces the guard built from the hub's allow list (tests). */
  guard?: UrlGuard;
}

/**
 * The smallest request every provider accepts: one word in, one boolean out. The clients have no
 * output-token setting below their own default, so the one-field schema is what keeps the reply
 * (and its cost) to a handful of tokens.
 */
const PING: JsonCompletion = {
  messages: [{ role: 'user', content: 'ping' }],
  schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
  schemaName: 'llm_check',
};

/** Reads `HUB_LLM_*` and `HUB_LLM_ALLOWED_HOSTS` as the running hub does, then checks that model. */
export async function runLlmCheck(env: Env, options: LlmCheckOptions = {}): Promise<LlmCheckResult> {
  let config: LlmCheckConfig;
  try {
    config = loadLlmCheckConfig(env);
  } catch (err) {
    // Any other error is reported as FAILED rather than thrown: a stack could quote a setting.
    return { ok: false, code: err instanceof ConfigError ? 'CONFIG' : 'FAILED' };
  }
  if (!config.HUB_LLM) return { ok: false, code: 'CONFIG' };
  return checkLlm(config.HUB_LLM, { ...options, guard: options.guard ?? createUrlGuard({ allowedHosts: config.LLM_ALLOWED_HOSTS }) });
}

/**
 * Sends the ping to the classify model, the one every hub task falls back to. The base URL passes
 * the guard first; the hub always allows the origin of its own base URL, so a local Ollama works
 * here exactly when it works for the hub. The result carries a code only: never the key, the
 * reply, or an error message (a network error can quote the URL, and the URL can hold credentials).
 */
export async function checkLlm(config: HubLlmConfig, options: LlmCheckOptions & { guard: UrlGuard }): Promise<LlmCheckResult> {
  if (config.baseUrl !== null) {
    try {
      await options.guard.check(config.baseUrl);
    } catch (err) {
      return { ok: false, code: err instanceof UnsafeUrlError ? 'BLOCKED' : 'FAILED' };
    }
  }

  // The clients fold a refused key, a refused connection and a bad model into one error code, so
  // the transport itself tells them apart: the last HTTP status seen, or that no answer came.
  const transport: { status: number | null; failed: boolean } = { status: null, failed: false };
  const send = options.fetch ?? globalThis.fetch;
  const observed: typeof fetch = async (input, init) => {
    try {
      const res = await send(input, init);
      transport.status = res.status;
      return res;
    } catch (err) {
      transport.failed = true;
      throw err;
    }
  };

  try {
    const client = createProviderClient(
      { kind: config.kind, baseUrl: config.baseUrl, model: config.models.classify, apiKey: config.apiKey },
      { guard: options.guard, fetch: observed, timeoutMs: options.timeoutMs ?? LLM_CHECK_TIMEOUT_MS },
    );
    await client.complete(PING);
    return { ok: true };
  } catch (err) {
    if (!(err instanceof LlmError)) return { ok: false, code: 'FAILED' };
    if (err.code === 'TIMEOUT') return { ok: false, code: 'TIMEOUT' };
    if (transport.status === 401 || transport.status === 403) return { ok: false, code: 'AUTH' };
    if (transport.failed && transport.status === null) return { ok: false, code: 'UNREACHABLE' };
    // A refused or cut reply still came back with HTTP 200: the key, the address and the model work.
    if (err.code === 'BAD_INPUT') return { ok: true };
    if (transport.status === null && err.code === 'NEED_SETUP') return { ok: false, code: 'CONFIG' };
    return { ok: false, code: 'FAILED' };
  }
}
