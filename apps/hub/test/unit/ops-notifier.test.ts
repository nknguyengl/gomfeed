import { describe, expect, it, vi } from 'vitest';
import type { Logger } from '../../src/platform/logger.ts';
import { createOpsNotifier, NO_OPS_NOTIFIER } from '../../src/platform/ops-notifier.ts';

// A fake token of Telegram's shape; not a real credential.
const TOKEN = '123456789:fake-ops-token-for-unit-tests';

function recordingLogger(): { logger: Logger; warnings: unknown[][] } {
  const warnings: unknown[][] = [];
  const logger = { warn: (...args: unknown[]) => warnings.push(args) } as unknown as Logger;
  return { logger, warnings };
}

/** Lets the notice sent in the background settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('operator notices', () => {
  it('posts the text to the operator chat through the Bot API', async () => {
    const fetchFake = vi.fn<typeof fetch>(async () => new Response('{"ok":true}', { status: 200 }));
    const { logger, warnings } = recordingLogger();
    createOpsNotifier({ apiRoot: 'https://api.telegram.org', token: TOKEN, chatId: '-100123', fetch: fetchFake }, logger).notify('Ngành mới: Gốm');
    await settle();
    expect(fetchFake).toHaveBeenCalledOnce();
    const [url, init] = fetchFake.mock.calls[0]!;
    expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(JSON.parse(String(init!.body))).toMatchObject({ chat_id: '-100123', text: 'Ngành mới: Gốm' });
    expect(warnings).toEqual([]);
  });

  it('logs a failure without the token and never throws', async () => {
    const { logger, warnings } = recordingLogger();
    const refused = vi.fn<typeof fetch>(async () => new Response('{"ok":false}', { status: 500 }));
    const down = vi.fn<typeof fetch>(async () => {
      throw new TypeError(`fetch failed for https://api.telegram.org/bot${TOKEN}/sendMessage`);
    });
    for (const fetchFake of [refused, down]) {
      expect(() => createOpsNotifier({ apiRoot: 'https://x.test', token: TOKEN, chatId: '1', fetch: fetchFake }, logger).notify('x')).not.toThrow();
    }
    await settle();
    expect(warnings).toEqual([
      [{ status: 500 }, 'operator notice not sent'],
      [{ reason: 'TypeError' }, 'operator notice not sent'],
    ]);
    expect(JSON.stringify(warnings)).not.toContain(TOKEN);
  });

  it('is a no-op without a configured bot and chat', () => {
    expect(createOpsNotifier(null, recordingLogger().logger)).toBe(NO_OPS_NOTIFIER);
  });
});
