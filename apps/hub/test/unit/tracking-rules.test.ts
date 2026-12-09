import { createHash } from 'node:crypto';
import { ButtonStyle, ComponentType } from 'discord-api-types/v10';
import { describe, expect, it } from 'vitest';
import { NOTICE_TEXT_MAX, replyNotice, type ReplyNotice } from '../../src/modules/approval/adapters/chat/reply-notice.ts';
import { renderNotice as discordNotice } from '../../src/modules/approval/adapters/discord/card-render.ts';
import { MESSAGE_MAX, renderNotice as telegramNotice } from '../../src/modules/approval/adapters/telegram/card-render.ts';
import { HASHED_TEXT_CHARS, replyDedupeKey, replyHashSource } from '../../src/modules/tracking/domain/reply-key.ts';
import {
  afterCheck,
  MAX_CHECK_FAILURES,
  MISSING_RECHECK_MS,
  nextStep,
  SIGNED_OUT_RECHECK_MS,
  WATCH_GRACE_MS,
  watchExpired,
  type WatchState,
} from '../../src/modules/tracking/domain/reply-schedule.ts';

const HOUR = 3600;
const OFFSETS = [HOUR, 6 * HOUR, 24 * HOUR, 72 * HOUR];
const POSTED = new Date('2026-11-20T00:00:00Z');
const at = (seconds: number) => new Date(POSTED.getTime() + seconds * 1000);
const watch = (fields: Partial<WatchState> = {}): WatchState => ({ postedAt: POSTED, step: 0, missingSeen: 0, failures: 0, ...fields });
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

describe('reply check schedule', () => {
  it('checks at each offset in turn and is done after the last', () => {
    expect(nextStep(POSTED, 0, OFFSETS, at(HOUR))).toEqual({ step: 1, nextCheckAt: at(6 * HOUR) });
    expect(nextStep(POSTED, 1, OFFSETS, at(6 * HOUR))).toEqual({ step: 2, nextCheckAt: at(24 * HOUR) });
    expect(nextStep(POSTED, 3, OFFSETS, at(72 * HOUR))).toEqual({ step: 4, nextCheckAt: null });
    expect(afterCheck(watch({ step: 3 }), 'ok', OFFSETS, at(72 * HOUR))).toMatchObject({ step: 4, nextCheckAt: null, stoppedReason: 'done' });
  });

  it('a late check covers every offset already past, so missed checks do not run back to back', () => {
    // Held back 30 hours: the 1 h, 6 h and 24 h checks are one check; the next is at 72 h.
    expect(nextStep(POSTED, 0, OFFSETS, at(30 * HOUR))).toEqual({ step: 3, nextCheckAt: at(72 * HOUR) });
    // Past the last offset: done, at most one check made up.
    expect(afterCheck(watch(), 'ok', OFFSETS, at(80 * HOUR))).toMatchObject({ step: 4, stoppedReason: 'done' });
  });

  it('a comment not found once is looked for again in an hour; twice in a row stops the watch as deleted', () => {
    const first = afterCheck(watch({ step: 1, failures: 2 }), 'comment_missing', OFFSETS, at(6 * HOUR));
    expect(first).toEqual({
      step: 1,
      missingSeen: 1,
      failures: 0,
      nextCheckAt: new Date(at(6 * HOUR).getTime() + MISSING_RECHECK_MS),
      stoppedReason: null,
      commentDeleted: false,
    });
    const second = afterCheck(watch({ step: 1, missingSeen: 1 }), 'comment_missing', OFFSETS, at(7 * HOUR));
    expect(second).toMatchObject({ nextCheckAt: null, stoppedReason: 'comment_deleted', commentDeleted: true });
    // Found again in between: the count starts over.
    expect(afterCheck(watch({ step: 1, missingSeen: 1 }), 'ok', OFFSETS, at(7 * HOUR))).toMatchObject({ missingSeen: 0, stoppedReason: null });
  });

  it('a missing post, like a missing comment, stops the watch only when missed twice in a row an hour apart', () => {
    const first = afterCheck(watch({ step: 1 }), 'post_missing', OFFSETS, at(6 * HOUR));
    expect(first).toMatchObject({ step: 1, missingSeen: 1, stoppedReason: null, nextCheckAt: new Date(at(6 * HOUR).getTime() + MISSING_RECHECK_MS) });
    expect(afterCheck(watch({ step: 1, missingSeen: 1 }), 'post_missing', OFFSETS, at(7 * HOUR))).toMatchObject({
      nextCheckAt: null,
      stoppedReason: 'post_missing',
      commentDeleted: false,
    });
    // The post back in between: the count starts over.
    expect(afterCheck(watch({ step: 1, missingSeen: 1 }), 'ok', OFFSETS, at(7 * HOUR))).toMatchObject({ missingSeen: 0, stoppedReason: null });
    // A missing comment after a missing post (or the other way) is the second miss; the last says what is gone.
    expect(afterCheck(watch({ missingSeen: 1 }), 'comment_missing', OFFSETS, at(2 * HOUR))).toMatchObject({ stoppedReason: 'comment_deleted', commentDeleted: true });
  });

  it('a watch expires a day past its last offset, whatever held it back', () => {
    const lastOffsetAt = at(72 * HOUR).getTime();
    expect(watchExpired(POSTED, OFFSETS, new Date(lastOffsetAt + WATCH_GRACE_MS - 1))).toBe(false);
    expect(watchExpired(POSTED, OFFSETS, new Date(lastOffsetAt + WATCH_GRACE_MS))).toBe(true);
  });

  it('a signed-out profile puts the check off an hour without counting a failure, until a day past the last offset', () => {
    const state = watch({ step: 1, missingSeen: 1, failures: 2 });
    expect(afterCheck(state, 'signed_out', OFFSETS, at(6 * HOUR))).toEqual({
      step: 1,
      missingSeen: 1,
      failures: 2,
      nextCheckAt: new Date(at(6 * HOUR).getTime() + SIGNED_OUT_RECHECK_MS),
      stoppedReason: null,
      commentDeleted: false,
    });
    const lastOffsetAt = at(72 * HOUR).getTime();
    expect(afterCheck(state, 'signed_out', OFFSETS, new Date(lastOffsetAt + WATCH_GRACE_MS - 1))).toMatchObject({ stoppedReason: null });
    expect(afterCheck(state, 'signed_out', OFFSETS, new Date(lastOffsetAt + WATCH_GRACE_MS))).toMatchObject({
      nextCheckAt: null,
      stoppedReason: 'failed',
      failures: 2,
    });
  });

  it('failed checks back off 1 h, 2 h, 4 h, 8 h and give up at the fifth', () => {
    const delays: number[] = [];
    let state = watch();
    for (let i = 1; i < MAX_CHECK_FAILURES; i++) {
      const next = afterCheck(state, 'failed', OFFSETS, at(HOUR));
      expect(next).toMatchObject({ failures: i, step: 0, stoppedReason: null });
      delays.push((next.nextCheckAt!.getTime() - at(HOUR).getTime()) / (HOUR * 1000));
      state = { ...state, failures: next.failures };
    }
    expect(delays).toEqual([1, 2, 4, 8]);
    expect(afterCheck(state, 'failed', OFFSETS, at(HOUR))).toMatchObject({ failures: MAX_CHECK_FAILURES, nextCheckAt: null, stoppedReason: 'failed' });
    // A check that worked clears the failures.
    expect(afterCheck(watch({ failures: 3 }), 'ok', OFFSETS, at(HOUR))).toMatchObject({ failures: 0 });
  });
});

describe('reply dedupe key', () => {
  it('uses the platform id when the page showed one', () => {
    expect(replyDedupeKey({ nativeId: ' 123 ', author: 'A', text: 'x' }, sha256)).toBe('n:123');
  });

  it('otherwise hashes the author and the start of the text, read the same way every time', () => {
    const key = replyDedupeKey({ nativeId: null, author: 'Lan Anh', text: 'Cảm ơn bạn' }, sha256);
    expect(key).toMatch(/^h:[0-9a-f]{64}$/);
    // Case of the author, spacing and Unicode form do not change the key.
    const decomposed = 'Cảm ơn bạn'.normalize('NFD');
    expect(replyDedupeKey({ nativeId: '  ', author: ' lan  ANH ', text: `  ${decomposed.replace(' ', '\n ')} ` }, sha256)).toBe(key);
    expect(replyDedupeKey({ nativeId: null, author: 'Lan Anh', text: 'Cảm ơn bạn!' }, sha256)).not.toBe(key);
    expect(replyDedupeKey({ nativeId: null, author: 'Minh', text: 'Cảm ơn bạn' }, sha256)).not.toBe(key);
  });

  it('covers only the first characters, so a "See more" opened later keeps the key', () => {
    const start = 'a'.repeat(HASHED_TEXT_CHARS);
    expect(replyHashSource('x', `${start} more`)).toBe(replyHashSource('x', `${start} other ending`));
  });
});

const notice = (fields: Partial<ReplyNotice> = {}): ReplyNotice => ({
  platform: 'facebook',
  author: 'Lan <b>',
  text: 'Cảm ơn & hẹn gặp',
  replyUrl: 'https://www.facebook.com/c/1?reply=2',
  postUrl: 'https://www.facebook.com/p/1',
  leadUrl: 'https://hub.example/w/ws/leads/l1',
  ...fields,
});

describe('reply notices', () => {
  it('quote at most NOTICE_TEXT_MAX characters of the reply', () => {
    expect(Array.from(replyNotice(notice({ text: 'á'.repeat(NOTICE_TEXT_MAX + 50) })).text)).toHaveLength(NOTICE_TEXT_MAX + 1);
    expect(replyNotice(notice()).text).toBe('Cảm ơn & hẹn gặp');
  });

  it('on Telegram: escaped HTML, link buttons for https, links in the text otherwise, never a callback', () => {
    const rendered = telegramNotice(notice());
    expect(rendered.text).toContain('<b>Lan &lt;b&gt;</b> replied');
    expect(rendered.text).toContain('<blockquote>Cảm ơn &amp; hẹn gặp</blockquote>');
    expect(rendered.keyboard).toEqual([
      [
        { text: 'Open reply', url: 'https://www.facebook.com/c/1?reply=2' },
        { text: 'Open lead', url: 'https://hub.example/w/ws/leads/l1' },
      ],
    ]);
    const local = telegramNotice(notice({ replyUrl: null, leadUrl: 'http://localhost:5173/w/ws/leads/l1' }));
    expect(local.keyboard).toEqual([[{ text: 'Open post', url: 'https://www.facebook.com/p/1' }]]);
    expect(local.text).toContain('Open lead: http://localhost:5173/w/ws/leads/l1');
    // A reply full of characters to escape still fits.
    const long = telegramNotice(replyNotice(notice({ author: '"'.repeat(200), text: '"'.repeat(NOTICE_TEXT_MAX + 10) })));
    expect(long.text.length).toBeLessThanOrEqual(MESSAGE_MAX);
  });

  it('on Discord: escaped markdown, no mentions, link buttons only', () => {
    const rendered = discordNotice(notice({ author: '@everyone *x*' }));
    expect(rendered.allowed_mentions).toEqual({ parse: [] });
    expect(rendered.embeds[0]!.description).toContain('**@everyone \\*x\\***');
    expect(rendered.embeds[0]!.url).toBe('https://www.facebook.com/c/1?reply=2');
    expect(rendered.components).toEqual([
      {
        type: ComponentType.ActionRow,
        components: [
          { type: ComponentType.Button, style: ButtonStyle.Link, label: 'Open reply', url: 'https://www.facebook.com/c/1?reply=2' },
          { type: ComponentType.Button, style: ButtonStyle.Link, label: 'Open lead', url: 'https://hub.example/w/ws/leads/l1' },
        ],
      },
    ]);
    expect(discordNotice(notice({ replyUrl: null })).components[0]!.components[0]).toMatchObject({ label: 'Open post', url: 'https://www.facebook.com/p/1' });
  });
});
