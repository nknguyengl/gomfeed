import { describe, expect, it, vi } from 'vitest';

import { HubError } from './errors';
import type { HubFetcher } from './fetcher';
import { suggestIndustry } from './industries';

const stream = (text: string) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );

describe('suggestIndustry', () => {
  it('turns a stream event that does not fit the contract into an INTERNAL HubError, not a ZodError', async () => {
    const fetcher = vi.fn<HubFetcher>(async () => stream('data: {"type":"no-such-step"}\n\n'));
    const error = await suggestIndustry(fetcher, 'ws-1', { description: 'Bán cà phê rang xay' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HubError);
    expect(error).toMatchObject({ code: 'INTERNAL', answered: false });
    expect((error as HubError).cause).toMatchObject({ name: 'ZodError' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
