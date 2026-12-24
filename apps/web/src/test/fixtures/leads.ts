import {
  type Channel,
  type ErrorCode,
  Lead,
  LeadDetail,
  type LeadEvent,
  type LeadEventKind,
  type LeadStatus,
  type MemberId,
  type OutreachPostState,
  SCORE_WEIGHTS,
  type ScoreBreakdown,
  type SkipKind,
} from '@gomfeed/contracts';

import { ACCOUNT_ID } from './accounts';
import { ITEM_SOURCE, LEAD_ITEM, type LeadPostKey } from './items';
import { fixtureId, ID_PREFIX, ME, TEAMMATE } from './workspace';

const MINUTE = 60_000;

const ACCOUNT_OF: Partial<Record<Channel, string>> = {
  facebook: ACCOUNT_ID.facebookSales,
  x: ACCOUNT_ID.xOps,
  reddit: ACCOUNT_ID.redditMain,
  instagram: ACCOUNT_ID.instagramStudio,
  threads: ACCOUNT_ID.threadsMain,
};

interface LeadSpec {
  post: LeadPostKey;
  status: LeadStatus;
  /** Each criterion in [0, 1]; null: not scored yet. */
  breakdown: [number, number, number, number, number] | null;
  reason?: string;
  assignee?: MemberId;
  draft?: string;
  /** The member who changed the model's draft. */
  editedBy?: MemberId;
  approvedBy?: MemberId | null;
  delivery?: { state: OutreachPostState; error?: [ErrorCode, string]; attempt?: number };
  recentlyContacted?: boolean;
  /** Why a skipped lead was skipped, when the member said. */
  skipKind?: SkipKind;
  /** Minutes from detection to the lead's last change. */
  span: number;
}

/**
 * One lead in every status, the pool and both holders, a draft the model wrote and one a member
 * edited, posting that went through, failed and left no trace, and a lead the model has not scored.
 */
const SPECS: LeadSpec[] = [
  {
    post: 'minhTran',
    status: 'pending_approval',
    breakdown: [1, 0.9, 0.95, 0.8, 0.95],
    reason: 'Chủ shop cần website bán hàng, có ngân sách và hạn chót rõ.',
    assignee: ME,
    draft: 'Chào anh Minh, bên em đã làm nhiều website bán hàng có VNPay và quản lý tồn kho. Em gửi anh vài mẫu và báo giá trong khoảng 25 triệu qua inbox nhé.',
    editedBy: ME,
    span: 9,
  },
  {
    post: 'quangBuilds',
    status: 'pending_approval',
    breakdown: [0.9, 0.85, 0.95, 0.7, 0.9],
    reason: 'Founder needs Stripe and auth wired into an existing Next.js MVP this week.',
    assignee: TEAMMATE,
    draft: 'Hi Quang, we ship Stripe and Supabase auth on Next.js often. Happy to take this on this week; sent a DM with two recent examples.',
    span: 30,
  },
  {
    post: 'indieMaker',
    status: 'pending_approval',
    breakdown: [0.7, 0.3, 0.75, 0.6, 0.8],
    reason: 'Small, well-scoped extension request with no budget stated.',
    draft: 'Hey! A Chrome extension that clips job posts into Notion is right up our alley. Could do it this weekend; DM me if you want a quick quote.',
    recentlyContacted: true,
    span: 40,
  },
  {
    post: 'devHunter',
    status: 'drafted',
    breakdown: [0.95, 0.9, 0.9, 0.8, 0.85],
    reason: 'Clinic chain hiring for a booking app with budget and timeline.',
    draft: 'Hi, we build React Native booking apps for clinics. Six weeks fits our usual timeline; portfolio and a rough plan are in your DMs.',
    span: 6,
  },
  {
    post: 'phuongAnh',
    status: 'drafted',
    breakdown: [0.9, 0.5, 0.95, 0.9, 0.95],
    reason: 'Chuỗi quán cần app đặt món, app shipper và trang quản trị.',
    assignee: TEAMMATE,
    draft: 'Chào chị Phương Anh, team em ở TP.HCM đã làm hệ thống đặt món cho chuỗi F&B, có app shipper. Em gửi chị hồ sơ năng lực qua tin nhắn nhé.',
    span: 15,
  },
  {
    post: 'smallBiz',
    status: 'drafted',
    breakdown: [0.85, 0.2, 0.8, 0.5, 0.7],
    reason: 'Bakery owner needs inventory tracking; budget unknown.',
    assignee: ME,
    draft: 'Hi! A simple inventory system for a bakery usually starts small. Happy to suggest options at a few price points if you share how many products you track.',
    span: 20,
  },
  {
    post: 'lanPham',
    status: 'detected',
    breakdown: [0.85, 0.4, 0.8, 0.7, 0.75],
    reason: 'Studio nail cần landing page đặt lịch.',
    span: 2,
  },
  {
    post: 'anonymous',
    status: 'detected',
    breakdown: [0.8, 0.1, 0.7, 1, 0.9],
    reason: 'Trung tâm tiếng Anh cần hệ thống quản lý học viên, chưa có ngân sách.',
    span: 3,
  },
  { post: 'kevin', status: 'detected', breakdown: null, span: 0 },
  {
    post: 'thuNguyen',
    status: 'approved',
    breakdown: [0.9, 0.5, 0.95, 0.85, 0.7],
    reason: 'Doanh nghiệp cần app Flutter quản lý kho nhiều chi nhánh.',
    assignee: ME,
    draft: 'Chào chị Thu, bên em đã làm app Flutter quản lý kho đồng bộ với phần mềm kế toán cho nhiều chi nhánh. Em xin phép nhắn tin để trao đổi chi tiết ạ.',
    approvedBy: ME,
    delivery: { state: 'scheduled' },
    span: 25,
  },
  {
    post: 'growthVn',
    status: 'dispatched',
    breakdown: [0.85, 0.8, 0.85, 0.7, 0.9],
    reason: 'Cần bot Telegram trả lời khách, có ngân sách.',
    draft: 'Chào bạn, mình làm được bot Telegram trả lời khách và đẩy đơn vào Google Sheets trong ngân sách 5 triệu. Mình nhắn bạn nhé.',
    approvedBy: null,
    delivery: { state: 'posting' },
    span: 12,
  },
  {
    post: 'anVo',
    status: 'posted',
    breakdown: [0.9, 0.3, 0.9, 0.6, 0.55],
    reason: 'Shop handmade cần website nhận đơn, ngân sách thấp.',
    assignee: ME,
    draft: 'Chào bạn, mình nhận làm website nhỏ nhận đơn cho shop handmade, giá hợp lý cho shop mới. Mình nhắn bạn vài mẫu nhé.',
    approvedBy: ME,
    delivery: { state: 'posted' },
    span: 50,
  },
  {
    post: 'maiLe',
    status: 'verified',
    breakdown: [0.9, 0.6, 0.85, 0.7, 0.35],
    reason: 'Startup hiring a designer and developer pair for a Framer rebuild.',
    assignee: TEAMMATE,
    draft: 'Hi Mai, we work as a designer and developer pair on Framer sites. Three to four weeks works for us; DMed you our recent launches.',
    approvedBy: TEAMMATE,
    delivery: { state: 'verified' },
    span: 90,
  },
  {
    post: 'haiDo',
    status: 'failed',
    breakdown: [0.9, 0.7, 0.9, 0.6, 0.5],
    reason: 'Công ty xây dựng cần web giới thiệu song ngữ, gấp.',
    assignee: ME,
    draft: 'Chào anh Hải, bên em làm web giới thiệu doanh nghiệp song ngữ, kịp trong 2 tuần. Em gửi anh mẫu qua tin nhắn nhé.',
    approvedBy: ME,
    delivery: { state: 'failed', error: ['NEED_LOGIN', 'The Facebook session expired before the comment was posted.'] },
    span: 70,
  },
  {
    post: 'saigonSpa',
    status: 'unknown',
    breakdown: [0.85, 0.5, 0.85, 0.5, 0.6],
    reason: 'Spa cần web đặt lịch có thanh toán cọc.',
    draft: 'Chào spa, bên mình làm web đặt lịch có thanh toán cọc online. Mình nhắn tin để gửi mẫu nhé.',
    approvedBy: null,
    delivery: { state: 'unknown', error: ['WRITE_UNKNOWN', 'The browser closed while posting; the comment may or may not be there.'], attempt: 2 },
    span: 45,
  },
  {
    post: 'techDaily',
    status: 'skipped',
    breakdown: [0.05, 0, 0.2, 0.3, 0.5],
    reason: 'A listicle, not someone hiring.',
    skipKind: 'not_a_lead',
    span: 5,
  },
  {
    post: 'throwawayPm',
    status: 'stale',
    breakdown: [0.6, 0.6, 0.5, 0.4, 0.1],
    reason: 'Asking for a price check, maybe a client later.',
    draft: 'Hi, $40k depends a lot on the custom checkout. Happy to give a second quote if you share the scope.',
    span: 60 * 48,
  },
];

const CRITERIA = ['realClient', 'budgetOrDeadline', 'serviceMatch', 'detail', 'freshness'] as const;

function toBreakdown(values: LeadSpec['breakdown']): ScoreBreakdown | null {
  if (!values) return null;
  return Object.fromEntries(CRITERIA.map((key, index) => [key, values[index] ?? 0])) as ScoreBreakdown;
}

function scoreOf(breakdown: ScoreBreakdown | null): number | null {
  if (!breakdown) return null;
  const sum = CRITERIA.reduce((total, key) => total + breakdown[key] * SCORE_WEIGHTS[key], 0);
  return Math.round(sum * 100) / 100;
}

const DRAFT_STATUSES: readonly LeadStatus[] = ['drafted', 'pending_approval', 'approved', 'dispatched', 'posted', 'verified', 'failed', 'unknown', 'stale'];
const APPROVED_STATUSES: readonly LeadStatus[] = ['approved', 'dispatched', 'posted', 'verified', 'failed', 'unknown'];
const DISPATCHED_STATUSES: readonly LeadStatus[] = ['dispatched', 'posted', 'verified', 'failed', 'unknown'];

/** The lead's history, oldest first, along the path its status implies. */
function historyOf(spec: LeadSpec, detectedAt: number, hasDraft: boolean): LeadEvent[] {
  const steps: [LeadEventKind, LeadStatus | null, LeadStatus, MemberId | null][] = [['detected', null, 'detected', null]];
  let status: LeadStatus = 'detected';
  const step = (kind: LeadEventKind, to: LeadStatus, actor: MemberId | null) => {
    steps.push([kind, status, to, actor]);
    status = to;
  };
  if (spec.breakdown) step('scored', 'detected', null);
  if (hasDraft) step('drafted', spec.status === 'pending_approval' ? 'pending_approval' : 'drafted', null);
  if (spec.assignee) step('claimed', status, spec.assignee);
  if (spec.editedBy) step('draft_edited', status, spec.editedBy);
  if (APPROVED_STATUSES.includes(spec.status)) step('approved', 'approved', spec.approvedBy ?? null);
  if (DISPATCHED_STATUSES.includes(spec.status)) step('dispatched', 'dispatched', null);
  if (spec.status === 'posted' || spec.status === 'verified') step('posted', 'posted', null);
  if (spec.status === 'verified') step('verified', 'verified', null);
  if (spec.status === 'failed') step('post_failed', 'failed', null);
  if (spec.status === 'unknown') step('post_unknown', 'unknown', null);
  if (spec.status === 'skipped') step('skipped', 'skipped', ME);
  if (spec.status === 'stale') step('stale', 'stale', null);

  const last = Math.max(steps.length - 1, 1);
  return steps.map(([kind, fromStatus, toStatus, actor], index) => ({
    kind,
    fromStatus,
    toStatus,
    actor,
    at: new Date(detectedAt + Math.round((spec.span * MINUTE * index) / last)).toISOString(),
  }));
}

function build(spec: LeadSpec, n: number): LeadDetail {
  const item = LEAD_ITEM[spec.post];
  const detectedAt = Date.parse(item.firstSeenAt) + MINUTE;
  const updatedAt = detectedAt + spec.span * MINUTE;
  const breakdown = toBreakdown(spec.breakdown);
  const hasDraft = spec.draft !== undefined && DRAFT_STATUSES.includes(spec.status);
  const events = historyOf(spec, detectedAt, hasDraft);
  const at = (kind: LeadEventKind) => events.find((event) => event.kind === kind)?.at ?? null;
  const approved = APPROVED_STATUSES.includes(spec.status);
  const accountId = ACCOUNT_OF[item.channel];
  const delivery = spec.delivery;

  const lead = Lead.parse({
    id: fixtureId(ID_PREFIX.lead, n),
    version: events.length,
    status: spec.status,
    item: { id: item.id, channel: item.channel, url: item.url, author: item.author, text: item.text, postedAt: item.postedAt },
    sourceIds: [ITEM_SOURCE.get(item.id)],
    score: scoreOf(breakdown),
    scoreBreakdown: breakdown,
    scoreReason: spec.reason ?? null,
    authorRecentlyContacted: spec.recentlyContacted ?? false,
    assignee: spec.assignee ?? null,
    claimedAt: spec.assignee ? at('claimed') : null,
    draft:
      hasDraft && spec.draft
        ? {
            text: spec.draft,
            model: 'claude-haiku-5-5',
            promptVersion: 'reply-v3',
            draftedAt: at('drafted'),
            editedBy: spec.editedBy ?? null,
            editedAt: spec.editedBy ? at('draft_edited') : null,
            needsReview: false,
          }
        : null,
    approval: approved && accountId ? { accountId, by: spec.approvedBy ?? null, at: at('approved') } : null,
    manualPost: null,
    skipKind: spec.status === 'skipped' ? (spec.skipKind ?? null) : null,
    post:
      approved && delivery
        ? {
            jobId: fixtureId(ID_PREFIX.job, 5000 + n),
            attempt: delivery.attempt ?? 1,
            state: delivery.state,
            notBefore: at('approved'),
            commentUrl: delivery.state === 'posted' || delivery.state === 'verified' ? `${item.url}?comment_id=${(70_000 + n).toString()}` : null,
            error: delivery.error ? { code: delivery.error[0], message: delivery.error[1] } : null,
          }
        : null,
    detectedAt: new Date(detectedAt).toISOString(),
    updatedAt: new Date(updatedAt).toISOString(),
  });
  return LeadDetail.parse({ lead, events });
}

/** Every lead with its history, keyed by id. */
export const LEAD_DETAILS: ReadonlyMap<string, LeadDetail> = new Map(
  SPECS.map((spec, index) => {
    const detail = build(spec, index + 1);
    return [detail.lead.id, detail];
  }),
);

/** Every lead in the hub's order: best score first, unscored last, then newest. */
export const LEADS: readonly Lead[] = [...LEAD_DETAILS.values()]
  .map((detail) => detail.lead)
  .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.detectedAt.localeCompare(a.detectedAt) || b.id.localeCompare(a.id));
