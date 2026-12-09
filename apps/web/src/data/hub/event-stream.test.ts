import { describe, expect, it } from 'vitest';

import { readEventStream, StreamStopped } from './event-stream';

const open = (text: string) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
    },
  });

describe('readEventStream', () => {
  it('hands each data line on and skips keep-alives', async () => {
    const seen: string[] = [];
    await readEventStream(open(': keep-alive\n\ndata: {"a":1}\n\ndata: {"b":2}\n\n'), (data) => {
      seen.push(data);
      return seen.length === 2;
    });
    expect(seen).toEqual(['{"a":1}', '{"b":2}']);
  });

  it('gives up on a stream that stays silent', async () => {
    await expect(readEventStream(open('data: {}\n\n'), () => false, { idleMs: 20 })).rejects.toEqual(new StreamStopped('idle'));
  });

  it('gives up when aborted, even if the body never fails', async () => {
    const controller = new AbortController();
    const reading = readEventStream(open(''), () => false, { signal: controller.signal });
    controller.abort();
    await expect(reading).rejects.toBeInstanceOf(StreamStopped);
  });
});
