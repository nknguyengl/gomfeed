import { DEFAULT_WRITE_LIMITS, OutreachBudgetList, OutreachPost, UnknownPostList } from '@gomfeed/contracts';

import { ACCOUNT_ID, ACCOUNT_LIST } from './accounts';
import { LEADS } from './leads';
import { ago, ahead, fixtureId, ID_PREFIX } from './workspace';

const handleOf = new Map(ACCOUNT_LIST.items.map((account) => [account.id as string, account.handle]));
const limitsOf = ({ perHour, perDay, minGapMinutes, jitterMinutes }: (typeof DEFAULT_WRITE_LIMITS)['facebook']) => ({ perHour, perDay, minGapMinutes, jitterMinutes });

/** Custom limits a manager set on the X account. */
export const CUSTOM_LIMITS = { perHour: 4, perDay: 16, minGapMinutes: 12, jitterMinutes: 6 };

/**
 * Budgets in every state the table shows: ready with the defaults, locked with custom limits, ramping
 * up with no free slot today, the ramp-up turned off, and auto-post held after a recent lock.
 */
export const OUTREACH_BUDGETS: OutreachBudgetList = OutreachBudgetList.parse({
  items: [
    {
      accountId: ACCOUNT_ID.facebookSales,
      platform: 'facebook',
      handle: 'sales-01',
      limits: limitsOf(DEFAULT_WRITE_LIMITS.facebook),
      custom: false,
      rampUp: true,
      rampUpUntil: ago(60 * 24 * 26),
      lockedUntil: null,
      usedLastHour: 1,
      usedToday: 4,
      nextSlotAt: ahead(18),
      autoPostBlocked: null,
    },
    {
      accountId: ACCOUNT_ID.xOps,
      platform: 'x',
      handle: 'northside_ops',
      limits: CUSTOM_LIMITS,
      custom: true,
      rampUp: true,
      rampUpUntil: ago(60 * 24 * 24),
      lockedUntil: ahead(5 * 60),
      usedLastHour: 0,
      usedToday: 2,
      nextSlotAt: ahead(5 * 60 + 15),
      autoPostBlocked: 'recent_lock',
    },
    {
      accountId: ACCOUNT_ID.threadsMain,
      platform: 'threads',
      handle: 'studio.demo',
      limits: limitsOf(DEFAULT_WRITE_LIMITS.threads),
      custom: false,
      rampUp: true,
      rampUpUntil: ahead(60 * 24 * 5),
      lockedUntil: null,
      usedLastHour: 1,
      usedToday: 3,
      nextSlotAt: null,
      autoPostBlocked: 'ramp_up',
    },
    {
      accountId: ACCOUNT_ID.redditMain,
      platform: 'reddit',
      handle: 'gomfeed_scout',
      limits: limitsOf(DEFAULT_WRITE_LIMITS.reddit),
      custom: false,
      rampUp: false,
      rampUpUntil: ahead(60 * 24 * 9),
      lockedUntil: null,
      usedLastHour: 0,
      usedToday: 0,
      nextSlotAt: ahead(3),
      autoPostBlocked: null,
    },
  ],
});

/** One posting attempt per approved lead, newest first, so the history and the leads agree. */
export const OUTREACH_POSTS: OutreachPost[] = OutreachPost.array().parse(
  LEADS.flatMap((lead) => {
    if (!lead.post || !lead.approval || !lead.draft) return [];
    const { post, approval } = lead;
    const finished = ['posted', 'verified', 'failed', 'unknown', 'cancelled'].includes(post.state);
    return [
      {
        jobId: post.jobId,
        leadId: lead.id,
        attempt: post.attempt,
        accountId: approval.accountId,
        accountHandle: handleOf.get(approval.accountId) ?? null,
        platform: lead.item.channel,
        postUrl: lead.item.url,
        text: lead.draft.text,
        state: post.state,
        approvedBy: approval.by,
        notBefore: post.notBefore,
        startedAt: post.state === 'scheduled' ? null : lead.updatedAt,
        finishedAt: finished && post.state !== 'unknown' ? lead.updatedAt : null,
        commentUrl: post.commentUrl,
        error: post.error,
      },
    ];
  }).sort((a, b) => b.notBefore.localeCompare(a.notBefore)),
);

const unknownPost = OUTREACH_POSTS.find((post) => post.state === 'unknown');
if (!unknownPost) throw new Error('the leads fixture has a write with an unknown outcome');

/** The unknown write twice over: once with a check that found nothing (so "not posted" is allowed), once without a check. */
export const UNKNOWN_POSTS: UnknownPostList = UnknownPostList.parse({
  items: [
    {
      post: unknownPost,
      lastHeartbeatAt: ago(50),
      latestVerify: { jobId: fixtureId(ID_PREFIX.job, 6001), state: 'succeeded', found: false, commentUrl: null, finishedAt: ago(30) },
      artifacts: [
        { id: fixtureId(ID_PREFIX.artifact, 1), contentType: 'image/png', jobId: unknownPost.jobId },
        { id: fixtureId(ID_PREFIX.artifact, 2), contentType: 'text/html', jobId: fixtureId(ID_PREFIX.job, 6001) },
      ],
      canMarkNotPosted: true,
    },
    {
      post: { ...unknownPost, jobId: fixtureId(ID_PREFIX.job, 6002), accountId: null, accountHandle: null, attempt: 1 },
      lastHeartbeatAt: ago(80),
      latestVerify: null,
      artifacts: [],
      canMarkNotPosted: false,
    },
  ],
});
