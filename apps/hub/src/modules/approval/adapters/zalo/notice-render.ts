import type { LeadStatus } from '@gomfeed/contracts';
import type { CardPlan } from '../chat/card-model.ts';
import type { ReplyNotice } from '../chat/reply-notice.ts';
import { ZALO_TEXT_MAX } from './zalo-api.ts';

/** The language of the workspace's lead texts (`lead_settings.language`). */
export type ZaloLanguage = 'vi' | 'en';

/**
 * What a Zalo message says, before its language is known: the platform, the score and the web
 * link of the lead. Never the author, the post, the draft or the text of a reply: those stay on
 * the web app. `none`: nothing to send (a card whose link went away).
 */
export type ZaloNotice = { kind: 'lead'; platform: string; score: number | null; webUrl: string } | { kind: 'reply'; platform: string; webUrl: string } | { kind: 'none' };

/** A lead still waiting for a decision; a notice sent late (after a quota pause) skips a decided one. */
const UNDECIDED: ReadonlySet<LeadStatus> = new Set(['detected', 'drafted', 'pending_approval']);

/** A card as a Zalo notice: only a live card of an undecided lead has one. Buttons are never shown. */
export function leadNotice(plan: CardPlan): ZaloNotice {
  if (plan.revoked || plan.body === null || !UNDECIDED.has(plan.body.status)) return { kind: 'none' };
  return { kind: 'lead', platform: plan.body.platform, score: plan.body.score, webUrl: plan.body.webUrl };
}

/** A reply notice as a Zalo notice: its platform and the lead's web page, without the reply. */
export function replyNotice(notice: ReplyNotice): ZaloNotice {
  return { kind: 'reply', platform: notice.platform, webUrl: notice.leadUrl };
}

const PLATFORM_NAMES: Readonly<Record<string, string>> = {
  facebook: 'Facebook',
  reddit: 'Reddit',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  x: 'X',
  threads: 'Threads',
  instagram: 'Instagram',
  linkedin: 'LinkedIn',
  zalo: 'Zalo',
};

/** How a platform id reads in a message. */
export function platformName(platform: string): string {
  const known = PLATFORM_NAMES[platform.toLowerCase()];
  if (known) return known;
  const plain = platform.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40);
  return plain === '' ? '?' : `${plain[0]!.toUpperCase()}${plain.slice(1)}`;
}

const scoreOf = (score: number | null): string | null => (score === null ? null : `${Math.round(Math.min(1, Math.max(0, score)) * 100)}/100`);

/** The plain text Zalo shows (no markup: Zalo prints it as typed; full links are clickable). */
export function noticeText(notice: Exclude<ZaloNotice, { kind: 'none' }>, language: ZaloLanguage): string {
  const platform = platformName(notice.platform);
  let text: string;
  if (notice.kind === 'lead') {
    const score = scoreOf(notice.score);
    text =
      language === 'vi'
        ? `Gom Feed: có khách tiềm năng mới trên ${platform}${score ? ` (điểm ${score})` : ''}.\nXem và duyệt trên web: ${notice.webUrl}`
        : `Gom Feed: new lead on ${platform}${score ? ` (score ${score})` : ''}.\nReview it on the web: ${notice.webUrl}`;
  } else {
    text =
      language === 'vi'
        ? `Gom Feed: có phản hồi mới trên ${platform} dưới bình luận của bạn.\nXem trên web: ${notice.webUrl}`
        : `Gom Feed: new reply on ${platform} under your comment.\nSee it on the web: ${notice.webUrl}`;
  }
  return text.slice(0, ZALO_TEXT_MAX);
}

/** What the bot answers in a chat, in the workspace's language. */
export const ZALO_REPLIES = {
  vi: {
    help: 'Đây là bot tự động của Gom Feed. Lấy mã liên kết trên web (Hồ sơ, mục Zalo) rồi gửi /link <mã> vào đây. Gửi /unlink để dừng nhận thông báo.',
    privateOnly: 'Hãy dùng bot này trong chat riêng.',
    linked: (workspace: string, member: string) =>
      `Đã liên kết với ${workspace} dưới tên ${member}.\nĐây là bot tự động của Gom Feed: bot chỉ báo khi có khách tiềm năng hoặc phản hồi mới, kèm link để xem và duyệt trên web. Bot không gửi nội dung bài viết, tên người đăng hay bản nháp. Gửi /unlink để dừng.`,
    invalidCode: 'Mã không đúng hoặc đã hết hạn. Lấy mã mới trên web (Hồ sơ, mục Zalo).',
    tooManyAttempts: 'Thử quá nhiều lần, hãy thử lại sau.',
    unlinked: 'Đã huỷ liên kết. Bạn sẽ không nhận thông báo từ bot này nữa.',
    notLinked: 'Chat này chưa liên kết với thành viên nào.',
    failed: 'Có lỗi xảy ra, hãy thử lại sau.',
  },
  en: {
    help: 'This is the automated Gom Feed bot. Get a link code in the web app (Profile, Zalo), then send /link <code> here. Send /unlink to stop the notifications.',
    privateOnly: 'Use this bot in a private chat.',
    linked: (workspace: string, member: string) =>
      `Linked to ${workspace} as ${member}.\nThis is the automated Gom Feed bot: it only tells you about new leads and replies, with a link to review them on the web. It never sends post text, author names or drafts. Send /unlink to stop.`,
    invalidCode: 'This code is invalid or has expired. Get a new one in the web app (Profile, Zalo).',
    tooManyAttempts: 'Too many attempts, try later.',
    unlinked: 'Unlinked. This bot will not notify you any more.',
    notLinked: 'This chat is not linked to a member.',
    failed: 'Something went wrong, try later.',
  },
} as const;
