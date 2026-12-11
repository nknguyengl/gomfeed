// The hub client's one request function: JSON in and out, every 2xx body parsed by the shared
// contracts schema, every non-2xx turned into a HubError carrying an ErrorCode.
import { ErrorBody } from '@gomfeed/contracts';
import { z } from 'zod';

import { codeForStatus, HubError } from './errors';
import type { HubFetcher } from './fetcher';

/** Schema of a 204 answer: the request hands it `null`. */
export const NoContent = z.null();

/** The HubError a non-2xx answer stands for: its `{ error }` body, or the status alone. */
export async function errorOf(res: Response): Promise<HubError> {
  const parsed = ErrorBody.safeParse(await res.json().catch(() => null));
  if (parsed.success) return new HubError(res.status, parsed.data.error.code, parsed.data.error.message);
  return new HubError(res.status, codeForStatus(res.status), `HTTP ${res.status}`, false);
}

async function request<T extends z.ZodType>(
  fetcher: HubFetcher,
  method: string,
  path: string,
  schema: T,
  body?: unknown,
  signal?: AbortSignal,
): Promise<z.infer<T>> {
  const headers: Record<string, string> = { accept: 'application/json' };
  // The hub's CSRF guard requires this content type on cookie-carrying writes with a body.
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetcher(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new HubError(0, 'BUSY', 'The hub is unreachable', false);
  }
  if (!res.ok) throw await errorOf(res);
  const json: unknown = res.status === 204 ? null : await res.json().catch(() => null);
  // A mismatch is a contract bug between hub and web: fail loudly instead of rendering garbage, but
  // as a HubError, so a screen tells it like any hub failure rather than showing zod's issue list.
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new HubError(res.status, 'INTERNAL', `The answer to ${method} ${path} does not match the contract`, false, { cause: parsed.error });
  return parsed.data;
}

/** Calls of `fetcher`, paths relative to `/api`. */
export function hub(fetcher: HubFetcher) {
  return {
    get: <T extends z.ZodType>(path: string, schema: T, signal?: AbortSignal) => request(fetcher, 'GET', path, schema, undefined, signal),
    post: <T extends z.ZodType>(path: string, schema: T, body: unknown = {}) => request(fetcher, 'POST', path, schema, body),
    patch: <T extends z.ZodType>(path: string, schema: T, body: unknown) => request(fetcher, 'PATCH', path, schema, body),
    put: <T extends z.ZodType>(path: string, schema: T, body?: unknown) => request(fetcher, 'PUT', path, schema, body),
    del: <T extends z.ZodType>(path: string, schema: T) => request(fetcher, 'DELETE', path, schema),
  };
}

/** Workspace-scoped calls: the workspace is always in the path (`/api/w/:ws/…`), never in the session. */
export function wsHub(fetcher: HubFetcher, ws: string) {
  const base = `/w/${encodeURIComponent(ws)}`;
  const calls = hub(fetcher);
  return {
    get: <T extends z.ZodType>(path: string, schema: T, signal?: AbortSignal) => calls.get(base + path, schema, signal),
    post: <T extends z.ZodType>(path: string, schema: T, body?: unknown) => calls.post(base + path, schema, body),
    patch: <T extends z.ZodType>(path: string, schema: T, body: unknown) => calls.patch(base + path, schema, body),
    put: <T extends z.ZodType>(path: string, schema: T, body?: unknown) => calls.put(base + path, schema, body),
    del: <T extends z.ZodType>(path: string, schema: T) => calls.del(base + path, schema),
  };
}
