import type { ErrorCode } from '@gomfeed/contracts';

import type { HubFetcher } from '@/data/hub/fetcher';

import { createFakeFetcher } from './fake-fetcher';

/** One back-office write as the hub received it. */
export interface SystemWrite {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

/** How the fake hub answers a write; throwing stands for a request that never got an answer. */
export type SystemWriteAnswer = (write: SystemWrite) => Response | Promise<Response>;

export const hubJson = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
export const hubFail = (status: number, code: ErrorCode, message = 'Refused by the fake hub.') => hubJson(status, { error: { code, message } });

/**
 * The fixture hub for reads, with every write to `/system/*` recorded and answered by the test,
 * so a test proves what was sent and how the screen took the answer.
 */
export function systemWriteFetcher(answer: SystemWriteAnswer): { fetcher: HubFetcher; writes: SystemWrite[] } {
  const reads = createFakeFetcher();
  const writes: SystemWrite[] = [];
  const fetcher: HubFetcher = async (path, init) => {
    const method = init?.method ?? 'GET';
    const url = new URL(path, 'http://hub.invalid');
    if (method === 'GET' || !url.pathname.startsWith('/system/')) return reads(path, init);
    const write = { method, path: url.pathname, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> };
    writes.push(write);
    return answer(write);
  };
  return { fetcher, writes };
}
