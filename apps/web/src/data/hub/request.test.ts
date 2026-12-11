import { SourceList } from '@gomfeed/contracts';
import { describe, expect, it, vi } from 'vitest';

import { SOURCE_LIST } from '@/test/fixtures/sources';

import { codeForStatus, errorCodeOf, HubError, isHubError } from './errors';
import type { HubFetcher } from './fetcher';
import { hub, NoContent, wsHub } from './request';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fetcher that answers `response` and records what it was asked. */
function answering(response: Response | (() => Promise<Response>)) {
  return vi.fn<HubFetcher>(async () => (typeof response === 'function' ? response() : response));
}

describe('hub request', () => {
  it('parses a 2xx body with the contract schema', async () => {
    const fetcher = answering(json(200, SOURCE_LIST));
    await expect(wsHub(fetcher, 'ws-1').get('/sources', SourceList)).resolves.toEqual(SOURCE_LIST);
    expect(fetcher).toHaveBeenCalledWith('/w/ws-1/sources', expect.objectContaining({ method: 'GET' }));
  });

  it('fails a 2xx body that does not fit the schema as an INTERNAL HubError, not a ZodError', async () => {
    const error = await hub(answering(json(200, { items: 'nope' })))
      .get('/x', SourceList)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HubError);
    expect(error).toMatchObject({ status: 200, code: 'INTERNAL', answered: false });
    expect((error as HubError).cause).toMatchObject({ name: 'ZodError' });
  });

  it('turns an error body into a HubError with its code and message', async () => {
    const error = await hub(answering(json(409, { error: { code: 'CONFLICT', message: 'Changed' } })))
      .get('/x', SourceList)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HubError);
    expect(error).toMatchObject({ status: 409, code: 'CONFLICT', message: 'Changed' });
  });

  it('maps a status without an error body to a code', async () => {
    await expect(hub(answering(new Response('<html>', { status: 401 }))).get('/x', SourceList)).rejects.toMatchObject({ code: 'NEED_LOGIN' });
    await expect(hub(answering(json(429, { message: 'slow' }))).get('/x', SourceList)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });

  it('reports an unreachable hub as BUSY', async () => {
    const fetcher = vi.fn<HubFetcher>(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(hub(fetcher).get('/x', SourceList)).rejects.toMatchObject({ status: 0, code: 'BUSY' });
  });

  it('passes a cancelled read through instead of calling it BUSY', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetcher = vi.fn<HubFetcher>(async () => {
      throw controller.signal.reason;
    });
    const error = await hub(fetcher)
      .get('/x', SourceList, controller.signal)
      .catch((e: unknown) => e);
    expect(isHubError(error)).toBe(false);
  });

  it('sends no content type on a read and JSON on a write', async () => {
    const fetcher = answering(() => Promise.resolve(new Response(null, { status: 204 })));
    await hub(fetcher).get('/x', NoContent);
    await hub(fetcher).post('/x', NoContent, { a: 1 });
    const [read, write] = fetcher.mock.calls.map(([, init]) => init);
    expect(read?.headers).not.toHaveProperty('content-type');
    expect(read?.body).toBeUndefined();
    expect(write).toMatchObject({ method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' } });
  });

  it('hands a 204 answer over as null', async () => {
    await expect(hub(answering(new Response(null, { status: 204 }))).del('/x', NoContent)).resolves.toBeNull();
  });

  it('encodes the workspace into its path segment', async () => {
    const fetcher = answering(json(200, SOURCE_LIST));
    await wsHub(fetcher, '../me').get('/sources', SourceList);
    expect(fetcher.mock.calls[0]?.[0]).toBe('/w/..%2Fme/sources');
  });
});

describe('hub errors', () => {
  it('maps statuses like the hub', () => {
    expect([401, 403, 404, 400, 422, 429, 503, 500].map((status) => codeForStatus(status))).toEqual([
      'NEED_LOGIN',
      'FORBIDDEN',
      'NOT_FOUND',
      'BAD_INPUT',
      'BAD_INPUT',
      'RATE_LIMITED',
      'BUSY',
      'INTERNAL',
    ]);
    expect(codeForStatus(400, 'DUPLICATE')).toBe('DUPLICATE');
    expect(codeForStatus(400, 'NOT_A_CODE')).toBe('BAD_INPUT');
  });

  it('reads the code of a HubError only', () => {
    expect(errorCodeOf(new HubError(403, 'FORBIDDEN', 'no'))).toBe('FORBIDDEN');
    expect(errorCodeOf(new Error('boom'))).toBeUndefined();
    expect(isHubError(new HubError(403, 'FORBIDDEN', 'no'), 'NOT_FOUND')).toBe(false);
  });
});
