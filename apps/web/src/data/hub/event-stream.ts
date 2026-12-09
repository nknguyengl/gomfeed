/** Why `readEventStream` gave up on a body that was still open. */
export class StreamStopped extends Error {
  readonly reason: 'idle' | 'aborted';

  constructor(reason: 'idle' | 'aborted') {
    super(reason === 'idle' ? 'The stream sent nothing for too long' : 'The stream was stopped');
    this.reason = reason;
    this.name = 'StreamStopped';
  }
}

export interface ReadEventStreamOptions {
  /** Gives up when nothing (not even a keep-alive) arrives for this long: a dead connection can hang without an error. */
  idleMs?: number;
  /** Gives up when aborted, whether or not the fetcher honours the signal itself. */
  signal?: AbortSignal;
}

/**
 * Reads a `text/event-stream` body and hands the `data` of each event to `onData`, in order, as it
 * arrives; comment lines (keep-alives) are skipped. Resolves when the body ends or `onData`
 * returns true (the last event it wants), rejects when the connection drops, goes idle or the
 * signal aborts.
 */
export async function readEventStream(
  body: ReadableStream<Uint8Array>,
  onData: (data: string) => boolean | void,
  { idleMs, signal }: ReadEventStreamOptions = {},
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const deliver = (block: string): boolean => {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(line.startsWith('data: ') ? 6 : 5))
      .join('\n');
    return data !== '' && onData(data) === true;
  };
  let stop: (error: StreamStopped) => void = () => undefined;
  const stopped = new Promise<never>((_, reject) => {
    stop = reject;
  });
  stopped.catch(() => undefined);
  const onAbort = () => stop(new StreamStopped('aborted'));
  if (signal?.aborted) onAbort();
  signal?.addEventListener('abort', onAbort);
  let idle: ReturnType<typeof setTimeout> | undefined;
  try {
    for (;;) {
      if (idleMs !== undefined) {
        clearTimeout(idle);
        idle = setTimeout(() => stop(new StreamStopped('idle')), idleMs);
      }
      const { done, value } = await Promise.race([reader.read(), stopped]);
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = done ? '' : blocks.pop()!;
      for (const block of blocks) if (deliver(block)) return;
      if (done) return;
    }
  } finally {
    clearTimeout(idle);
    signal?.removeEventListener('abort', onAbort);
    reader.cancel().catch(() => undefined);
  }
}
