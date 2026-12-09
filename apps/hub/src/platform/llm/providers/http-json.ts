import { isIP, type LookupFunction } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import { LlmError } from '../llm-client.ts';
import { UnsafeUrlError, type CheckedUrl, type UrlGuard } from '../ssrf-guard.ts';

/** Shared by the HTTP providers (Ollama, OpenAI-compatible). */
export interface HttpProviderOptions {
  /** Base URL, e.g. `http://127.0.0.1:11434` or `https://api.example.com/v1`. */
  baseUrl: string;
  model: string;
  apiKey?: string | null;
  /** Per request; a 7B model on CPU can take a minute for one post. */
  timeoutMs?: number;
  fetch?: typeof fetch;
  /** Checked before every request; absent for the hub's own configured endpoint. */
  guard?: UrlGuard;
}

export const DEFAULT_TIMEOUT_MS = 120_000;

/**
 * `path` under the base URL, keeping the base's own path (`https://h/v1` + `chat/completions` is
 * `https://h/v1/chat/completions`). A base with a query or a fragment is refused: the endpoint
 * would drop or misplace it.
 */
export function endpointOf(baseUrl: string, path: string): string {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new LlmError('NEED_SETUP', 'The base URL is not a valid URL');
  }
  if (base.search || base.hash) throw new LlmError('NEED_SETUP', 'The base URL must not have a query or a fragment');
  if (!base.pathname.endsWith('/')) base.pathname = `${base.pathname}/`;
  return new URL(path.replace(/^\/+/, ''), base).href;
}

/** Connects only to the addresses the guard approved; the URL's host still names the TLS server. */
function pinnedAgent(addresses: readonly string[]): Agent {
  const pinned = addresses.map((address) => ({ address, family: isIP(address) }));
  const lookup: LookupFunction = (_hostname, options, callback) => {
    if (options.all) callback(null, pinned);
    else callback(null, pinned[0]!.address, pinned[0]!.family);
  };
  return new Agent({ connect: { lookup } });
}

interface PostInit {
  method: 'POST';
  headers: Record<string, string>;
  body: string;
  redirect: 'manual';
  signal: AbortSignal;
}

/** The part of a fetch response `postJson` and `postLines` read (the global and undici responses both fit). */
interface JsonResponse {
  status: number;
  ok: boolean;
  body: (AsyncIterable<Uint8Array> & { cancel(): Promise<void> }) | null;
  json(): Promise<unknown>;
}

type PostOptions = Pick<HttpProviderOptions, 'apiKey' | 'timeoutMs' | 'fetch' | 'guard'> & {
  onStatus?: (status: number) => LlmError | null;
  /** Extra request headers; they cannot replace the content type or the key. */
  headers?: Record<string, string>;
};

/**
 * POST a JSON body and hand the answer to `read` while the connection is open. With a guard, the
 * URL is checked first and the connection goes only to the addresses it approved (no second DNS
 * answer). Redirects are refused (a redirect could point past the URL guard); network failures are
 * `NEED_SETUP`, the timeout (over the whole answer, body included) is `TIMEOUT`, 401/403 are
 * `NEED_SETUP` (the key), 429 is `RATE_LIMITED`. Other statuses go to `onStatus` first, then
 * default to `UPSTREAM_BROKEN`. Messages never contain the key.
 */
async function post<T>(label: string, url: string, body: unknown, options: PostOptions, read: (res: JsonResponse) => Promise<T>): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let checked: CheckedUrl | null = null;
  if (options.guard) {
    try {
      checked = await options.guard.check(url);
    } catch (err) {
      if (err instanceof UnsafeUrlError) throw new LlmError('NEED_SETUP', err.message);
      throw err;
    }
  }
  const headers: Record<string, string> = { ...options.headers, 'content-type': 'application/json' };
  if (options.apiKey) headers.authorization = `Bearer ${options.apiKey}`;
  const init: PostInit = { method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) };
  // A replacement fetch (tests) has no network to pin; otherwise the checked addresses are the only ones used.
  const dispatcher = !options.fetch && checked?.addresses ? pinnedAgent(checked.addresses) : null;
  const timedOut = (err: unknown) => err instanceof Error && err.name === 'TimeoutError';
  try {
    let res: JsonResponse;
    try {
      if (options.fetch) res = (await options.fetch(url, init)) as unknown as JsonResponse;
      else if (dispatcher) res = (await undiciFetch(url, { ...init, dispatcher })) as unknown as JsonResponse;
      else res = (await fetch(url, init)) as unknown as JsonResponse;
    } catch (err) {
      if (timedOut(err)) throw new LlmError('TIMEOUT', `${label} did not answer within ${timeoutMs / 1000}s`);
      throw new LlmError('NEED_SETUP', `${label} is unreachable: ${err instanceof Error ? err.message : String(err)}`);
    }
    await checkStatus(label, res, options.onStatus);
    try {
      return await read(res);
    } catch (err) {
      if (err instanceof LlmError) throw err;
      if (timedOut(err)) throw new LlmError('TIMEOUT', `${label} did not finish its answer within ${timeoutMs / 1000}s`);
      throw new LlmError('UPSTREAM_BROKEN', `${label} broke off its answer: ${err instanceof Error ? err.message : String(err)}`);
    }
  } finally {
    await dispatcher?.close();
  }
}

/** POST a JSON body and return the parsed JSON answer (see `post`). */
export function postJson(label: string, url: string, body: unknown, options: PostOptions): Promise<unknown> {
  return post(label, url, body, options, async (res) => {
    try {
      return await res.json();
    } catch (err) {
      if (err instanceof Error && err.name === 'TimeoutError') throw err;
      throw new LlmError('UPSTREAM_BROKEN', `${label} answered with invalid JSON`);
    }
  });
}

/**
 * POST a JSON body and hand each non-empty line of the streamed answer to `onLine`, as it arrives
 * (NDJSON and server-sent events are both read this way; see `post` for the errors).
 */
export function postLines(label: string, url: string, body: unknown, options: PostOptions, onLine: (line: string) => void): Promise<void> {
  return post(label, url, body, options, async (res) => {
    if (!res.body) throw new LlmError('UPSTREAM_BROKEN', `${label} answered with no body`);
    const decoder = new TextDecoder();
    let pending = '';
    for await (const chunk of res.body) {
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split(/\r?\n/);
      pending = lines.pop()!;
      for (const line of lines) if (line.trim() !== '') onLine(line);
    }
    pending += decoder.decode();
    if (pending.trim() !== '') onLine(pending);
  });
}

async function checkStatus(label: string, res: JsonResponse, onStatus: ((status: number) => LlmError | null) | undefined): Promise<void> {
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel();
    throw new LlmError('NEED_SETUP', `${label} answered with a redirect (HTTP ${res.status}); redirects are not followed, use the final URL`);
  }
  if (!res.ok) {
    await res.body?.cancel();
    const mapped = onStatus?.(res.status);
    if (mapped) throw mapped;
    if (res.status === 401 || res.status === 403) throw new LlmError('NEED_SETUP', `${label} refused the credentials (HTTP ${res.status})`);
    if (res.status === 429) throw new LlmError('RATE_LIMITED', `${label} is rate limiting (HTTP 429)`);
    throw new LlmError('UPSTREAM_BROKEN', `${label} answered HTTP ${res.status}`);
  }
}
