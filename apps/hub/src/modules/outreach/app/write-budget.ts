import { Inject, Injectable } from '@nestjs/common';
import { type ActiveHours, AUTHOR_COOLDOWN_DAYS, AUTO_POST_LOCK_COOLDOWN_DAYS, type AutoPostBlock, BUDGET_HORIZON_HOURS, DEFAULT_OUTREACH_HOURS, DEFAULT_WRITE_LIMITS, isKnownTimeZone, localDay, type OutreachBudget, type OutreachBudgetList, type OutreachBudgetPage, type OutreachBudgetQuery, SIMILAR_TEXT_DAYS, SocialAccountId, isWritePlatform, WRITE_PLATFORMS, type WritePlatform, type WriteLimits, type WriteLimitsInput } from '@gomfeed/contracts';
import { and, asc, eq, gt, gte, inArray, lte, or, sql } from 'drizzle-orm';
import { recordAudit } from '../../../platform/audit.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { pageInMemory, timeOf, type InMemorySort } from '../../../platform/paging.ts';
import { notify } from '../../../platform/nest/notify-hub.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { accountHealth, socialAccounts } from '../../accounts/system.ts';
import { agentJobs, AgentJobsService, AgentRests, agents, restOpensAt } from '../../agents/index.ts';
import { DEFAULT_TIMEZONE } from '../../identity/index.ts';
import { dispatchTime, findSlot, groupKeyOf, rampedLimits, rampUpUntil } from '../domain/slot-rules.ts';
import { budgetReservations, outreachSettings, postedComments, writeLimits } from '../schema.ts';
import { OUTREACH_CLOCK, type OutreachClock } from './outreach-clock.ts';
import { postIdempotencyKey } from './post-key.ts';

const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;
/** Slots further from now than this cannot affect a slot within the horizon (a day, an hour or a gap away). */
const SLOT_WINDOW_MS = 2 * DAY_MS;
/** Near-identical texts: trigram similarity above this (pg_trgm, schema `extensions`). */
const SIMILARITY_THRESHOLD = 0.8;
/** Slots that count: waiting to post, posted, or posted beyond the post's one live slot. */
const LIVE = ['held', 'used', 'extra'] as const;

/** One posting attempt to place in its account's budget. */
export interface ReserveRequest {
  leadId: string;
  itemId: string;
  postUrl: string;
  authorKey: string | null;
  text: string;
  accountId: string;
  attempt: number;
  /** The member who approved; null: auto-post. */
  approvedBy: string | null;
  /**
   * Refuse (409 `WRITES_OFF`) when the account's agent has posting turned off. A new approval
   * does; a retry of an already approved text queues anyway and waits for the switch.
   */
  requireWrites: boolean;
}

/** A comment a member posted themselves, outside the hub. */
export interface ManualPost {
  leadId: string;
  itemId: string;
  authorKey: string | null;
  text: string;
  /** The lead's latest posting attempt, if it was ever approved. */
  postJobId: string | null;
}

/** States of a `write.comment` that may still post, or may have posted without the hub knowing. */
const LIVE_WRITE = ['queued', 'leased', 'started', 'unknown'] as const;

export interface Reservation {
  jobId: string;
  slotAt: Date;
}

type AccountRow = typeof socialAccounts.$inferSelect;

/** The platform of an account that posts; a read-only account (TikTok) is refused: its leads are answered by hand. */
export function writePlatformOf(account: Pick<AccountRow, 'platform'>): WritePlatform {
  if (!isWritePlatform(account.platform)) throw new HubHttpError(400, 'BAD_INPUT', 'TikTok leads are answered by hand: the account does not post');
  return account.platform;
}
type HealthRow = typeof accountHealth.$inferSelect;

/** The custom limits of a `write_limits` row; null without a row or with the platform defaults. */
function customLimits(row: typeof writeLimits.$inferSelect | undefined): WriteLimits | null {
  if (!row || row.perHour === null || row.perDay === null || row.minGapMinutes === null || row.jitterMinutes === null) return null;
  return { perHour: row.perHour, perDay: row.perDay, minGapMinutes: row.minGapMinutes, jitterMinutes: row.jitterMinutes };
}

/** Until when the account ramps up; null once past it or with ramp-up off. */
const rampUpEnd = (createdAt: Date, rampUp: boolean, now: Date): Date | null => (rampUp ? rampUpUntil(createdAt, now) : null);

const duplicate = (message: string) => new HubHttpError(409, 'DUPLICATE', message);

const budgetSort: InMemorySort<OutreachBudget, NonNullable<OutreachBudgetQuery['sort']>['field']> = {
  id: (b) => b.accountId,
  handle: (b) => b.handle,
  usedToday: (b) => b.usedToday,
  nextSlotAt: (b) => timeOf(b.nextSlotAt),
};

/**
 * Write budgets of the workspace's accounts: the slot of every posting attempt, held from the
 * approval until it posted (then used) or ended without posting (then released). Every check and
 * write runs in the caller's tenant transaction.
 */
@Injectable()
export class WriteBudget {
  constructor(
    private readonly tenant: TenantTx,
    private readonly jobs: AgentJobsService,
    private readonly rests: AgentRests,
    @Inject(OUTREACH_CLOCK) private readonly clock: OutreachClock,
  ) {}

  now(): Date {
    return this.clock();
  }

  async timeZone(): Promise<string> {
    const result = await this.tenant.tx.execute<{ timezone: string }>(
      sql`select timezone from workspace_settings where workspace_id = ${this.tenant.workspaceId}`,
    );
    const timeZone = result.rows[0]?.timezone ?? DEFAULT_TIMEZONE;
    // Settings validate the zone; one the runtime no longer knows falls back to the default, not UTC.
    return isKnownTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  }

  async activeHours(): Promise<ActiveHours> {
    const [row] = await this.tenant.tx
      .select({ start: outreachSettings.activeHoursStart, end: outreachSettings.activeHoursEnd })
      .from(outreachSettings);
    return row ? [row.start, row.end] : DEFAULT_OUTREACH_HOURS;
  }

  /** The account's limits in force (before ramp-up), whether they are its own, and whether ramp-up is on. */
  async limitsOf(accountId: string, platform: WritePlatform): Promise<{ limits: WriteLimits; custom: boolean; rampUp: boolean }> {
    const [row] = await this.tenant.tx.select().from(writeLimits).where(eq(writeLimits.accountId, accountId));
    const rampUp = row?.rampUp ?? true;
    const custom = customLimits(row);
    if (custom) return { limits: custom, custom: true, rampUp };
    const { perGroupPerDay: _perGroup, ...limits } = DEFAULT_WRITE_LIMITS[platform];
    return { limits, custom: false, rampUp };
  }

  /** The account's limits as they apply at `now`: halved while it ramps up. */
  private async effectiveLimits(account: Pick<AccountRow, 'id' | 'platform' | 'createdAt'>, now: Date): Promise<WriteLimits> {
    const { limits, rampUp } = await this.limitsOf(account.id, writePlatformOf(account));
    return rampedLimits(limits, rampUpEnd(account.createdAt, rampUp, now) !== null);
  }

  /**
   * Places one posting attempt: checks the account (assigned, posting on when asked, not locked), the anti-spam rules
   * (the post, its author in 7 days, a near-identical text in 7 days), finds the earliest slot,
   * and queues the `write.comment` job for it. The account row stays locked until the transaction
   * ends, so two approvals on one account cannot take the same slot; the post's group is locked for
   * per-group counts likewise.
   */
  private async assertWritesOn(agentId: string): Promise<void> {
    const [agent] = await this.tenant.tx.select({ writes: agents.writes }).from(agents).where(eq(agents.id, agentId));
    if (!agent?.writes) {
      throw new HubHttpError(409, 'WRITES_OFF', 'Posting is turned off on the agent of this account (run `gomfeed writes on` on that machine)');
    }
  }

  async reserve(request: ReserveRequest): Promise<Reservation> {
    const tx = this.tenant.tx;
    const [row] = await tx
      .select({ account: socialAccounts, health: accountHealth })
      .from(socialAccounts)
      .leftJoin(accountHealth, eq(accountHealth.socialAccountId, socialAccounts.id))
      .where(eq(socialAccounts.id, request.accountId))
      .for('no key update', { of: socialAccounts });
    if (!row) throw new HubHttpError(404, 'NOT_FOUND', 'No such account in this workspace');
    const { account, health } = row;
    if (!account.agentId || !account.profile) throw new HubHttpError(409, 'AGENT_OFFLINE', 'The account is not assigned to an agent');
    if (request.requireWrites) await this.assertWritesOn(account.agentId);
    const now = this.now();
    if (health?.lockedUntil && health.lockedUntil > now) {
      throw new HubHttpError(409, 'CHECKPOINT', `The account is locked until ${health.lockedUntil.toISOString()}`);
    }
    const platform = writePlatformOf(account);
    const timeZone = await this.timeZone();

    await this.assertNotDuplicate(request, now);

    const groupKey = groupKeyOf(platform, request.postUrl);
    if (groupKey !== null) {
      // Per-group counts span accounts: one lock per group and workspace until the commit.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`outreach-group:${this.tenant.workspaceId}:${groupKey}`}, 0))`);
    }
    const slotAt = await this.nextSlot(account, now, timeZone, groupKey, Math.random, await this.opensAfterRest(account));
    if (!slotAt) {
      throw new HubHttpError(409, 'BUDGET_EXHAUSTED', `The account has no free slot in the next ${BUDGET_HORIZON_HOURS} hours`);
    }
    const jobId = await this.jobs.enqueue({
      kind: 'write.comment',
      input: {
        platform,
        url: request.postUrl,
        text: request.text,
        idempotencyKey: postIdempotencyKey(request.leadId, request.attempt),
        account: account.handle,
      },
      agentId: account.agentId,
      profile: account.profile,
      socialAccountId: account.id,
      notBefore: slotAt,
    });
    await tx.insert(budgetReservations).values({
      workspaceId: this.tenant.workspaceId,
      accountId: account.id,
      leadId: request.leadId,
      jobId,
      itemId: request.itemId,
      attempt: request.attempt,
      approvedBy: request.approvedBy,
      groupKey,
      authorKey: request.authorKey,
      postUrl: request.postUrl,
      text: request.text,
      slotAt,
    });
    await this.changed();
    return { jobId, slotAt };
  }

  /**
   * A member posted the comment themselves. Refused (409 `CONFLICT`) while a write of the lead may
   * still post: the agent would add a second comment. Otherwise the comment is recorded where the
   * anti-spam checks look (the post, its author, the text), with no job and no account; it holds
   * no slot, since the hub posted nothing.
   */
  async recordManualPost(post: ManualPost): Promise<void> {
    const tx = this.tenant.tx;
    const attempts = tx.select({ jobId: budgetReservations.jobId }).from(budgetReservations).where(eq(budgetReservations.leadId, post.leadId));
    const [live] = await tx
      .select({ id: agentJobs.id })
      .from(agentJobs)
      .where(
        and(
          eq(agentJobs.kind, 'write.comment'),
          inArray(agentJobs.state, [...LIVE_WRITE]),
          post.postJobId === null ? inArray(agentJobs.id, attempts) : or(eq(agentJobs.id, post.postJobId), inArray(agentJobs.id, attempts)),
        ),
      )
      .limit(1);
    if (live) throw new HubHttpError(409, 'CONFLICT', 'An agent may still post a comment on this lead; wait for its attempt to end');
    await tx
      .insert(postedComments)
      .values({ workspaceId: this.tenant.workspaceId, leadId: post.leadId, itemId: post.itemId, jobId: null, manual: true, authorKey: post.authorKey, text: post.text })
      .onConflictDoNothing();
  }

  private async assertNotDuplicate(request: ReserveRequest, now: Date): Promise<void> {
    const tx = this.tenant.tx;
    const [samePost] = await tx
      .select({ id: budgetReservations.id })
      .from(budgetReservations)
      .where(
        and(
          inArray(budgetReservations.state, [...LIVE]),
          sql`(${budgetReservations.itemId} = ${request.itemId} or ${budgetReservations.postUrl} = ${request.postUrl})`,
        ),
      )
      .limit(1);
    const [commented] = await tx.select({ id: postedComments.id }).from(postedComments).where(eq(postedComments.itemId, request.itemId)).limit(1);
    if (samePost || commented) throw duplicate('This post already has a comment, or one is scheduled');

    const since = (days: number) => new Date(now.getTime() - days * DAY_MS);
    if (request.authorKey !== null) {
      const [sameAuthor] = await tx
        .select({ id: budgetReservations.id })
        .from(budgetReservations)
        .where(
          and(
            inArray(budgetReservations.state, [...LIVE]),
            eq(budgetReservations.authorKey, request.authorKey),
            gt(budgetReservations.createdAt, since(AUTHOR_COOLDOWN_DAYS)),
          ),
        )
        .limit(1);
      const [commentedAuthor] = sameAuthor
        ? [sameAuthor]
        : await tx
            .select({ id: postedComments.id })
            .from(postedComments)
            .where(and(eq(postedComments.authorKey, request.authorKey), gt(postedComments.postedAt, since(AUTHOR_COOLDOWN_DAYS))))
            .limit(1);
      if (commentedAuthor) throw duplicate(`This author already got a comment in the last ${AUTHOR_COOLDOWN_DAYS} days`);
    }
    const [similar] = await tx
      .select({ id: budgetReservations.id })
      .from(budgetReservations)
      .where(
        and(
          inArray(budgetReservations.state, [...LIVE]),
          gt(budgetReservations.createdAt, since(SIMILAR_TEXT_DAYS)),
          sql`extensions.similarity(${budgetReservations.text}, ${request.text}) > ${SIMILARITY_THRESHOLD}`,
        ),
      )
      .limit(1);
    const [similarComment] = similar
      ? [similar]
      : await tx
          .select({ id: postedComments.id })
          .from(postedComments)
          .where(
            and(
              gt(postedComments.postedAt, since(SIMILAR_TEXT_DAYS)),
              sql`extensions.similarity(${postedComments.text}, ${request.text}) > ${SIMILARITY_THRESHOLD}`,
            ),
          )
          .limit(1);
    if (similarComment) throw duplicate(`A nearly identical comment was posted or scheduled in the last ${SIMILAR_TEXT_DAYS} days`);
  }

  /** Live slots of the account, or of the group across the workspace, near `now`. */
  private async liveSlots(filter: { accountId: string } | { groupKey: string }, now: Date): Promise<Date[]> {
    const owner = 'accountId' in filter ? eq(budgetReservations.accountId, filter.accountId) : eq(budgetReservations.groupKey, filter.groupKey);
    const rows = await this.tenant.tx
      .select({ slotAt: budgetReservations.slotAt })
      .from(budgetReservations)
      .where(
        and(
          owner,
          inArray(budgetReservations.state, [...LIVE]),
          gte(budgetReservations.slotAt, new Date(now.getTime() - SLOT_WINDOW_MS)),
          lte(budgetReservations.slotAt, new Date(now.getTime() + SLOT_WINDOW_MS)),
        ),
      );
    return rows.map((r) => r.slotAt);
  }

  /** When the account works again after a rest of its agent; null without one. A comment approved meanwhile waits for it. */
  private async opensAfterRest(account: Pick<AccountRow, 'id' | 'agentId'>): Promise<Date | null> {
    const rest = account.agentId ? await this.rests.of(account.agentId) : null;
    return rest && restOpensAt(rest, account.id);
  }

  /** The earliest free slot of the account from `now`, or from `notBefore` (the end of its lock or its agent's rest). */
  private async nextSlot(
    account: AccountRow,
    now: Date,
    timeZone: string,
    groupKey: string | null,
    random: () => number,
    notBefore: Date | null = null,
  ): Promise<Date | null> {
    const platform = writePlatformOf(account);
    const limits = await this.effectiveLimits(account, now);
    const from = notBefore && notBefore > now ? notBefore : now;
    const perGroupPerDay = groupKey === null ? null : DEFAULT_WRITE_LIMITS[platform].perGroupPerDay;
    return findSlot({
      now: from,
      timeZone,
      hours: await this.activeHours(),
      limits,
      perGroupPerDay,
      accountSlots: await this.liveSlots({ accountId: account.id }, from),
      groupSlots: groupKey === null ? [] : await this.liveSlots({ groupKey }, from),
      random,
      horizonHours: BUDGET_HORIZON_HOURS - (from.getTime() - now.getTime()) / HOUR_MS,
    });
  }

  /**
   * When a queued write of the account may start, judged on what really happened: the writes that
   * started, not the slots planned before an agent went away. Null when it may start now; else the
   * instant it should wait for, which becomes its slot.
   */
  async dispatchAt(accountId: string, jobId: string): Promise<Date | null> {
    const tx = this.tenant.tx;
    const [account] = await tx.select().from(socialAccounts).where(eq(socialAccounts.id, accountId));
    if (!account) return null;
    const now = this.now();
    const limits = await this.effectiveLimits(account, now);
    const started = await tx
      .select({ at: agentJobs.startedAt })
      .from(agentJobs)
      .where(
        and(
          eq(agentJobs.socialAccountId, accountId),
          eq(agentJobs.kind, 'write.comment'),
          sql`${agentJobs.id} <> ${jobId}`,
          gte(agentJobs.startedAt, new Date(now.getTime() - SLOT_WINDOW_MS)),
        ),
      );
    const waiting = await tx
      .select({ at: budgetReservations.slotAt })
      .from(budgetReservations)
      .where(
        and(
          eq(budgetReservations.accountId, accountId),
          eq(budgetReservations.state, 'held'),
          sql`${budgetReservations.jobId} <> ${jobId}`,
          gt(budgetReservations.slotAt, now),
          lte(budgetReservations.slotAt, new Date(now.getTime() + SLOT_WINDOW_MS)),
        ),
      );
    const at = dispatchTime({
      now,
      timeZone: await this.timeZone(),
      hours: await this.activeHours(),
      limits,
      started: started.flatMap((r) => (r.at ? [r.at] : [])),
      waiting: waiting.map((r) => r.at),
      random: Math.random,
      horizonHours: BUDGET_HORIZON_HOURS,
    });
    if (at === null) return null;
    await tx.update(budgetReservations).set({ slotAt: at }).where(eq(budgetReservations.jobId, jobId));
    await this.changed();
    return at;
  }

  /** The slot goes back (job cancelled, failed, or resolved as not posted). */
  async release(jobId: string): Promise<boolean> {
    const released = await this.tenant.tx
      .update(budgetReservations)
      .set({ state: 'released', releasedAt: sql`now()` })
      .where(and(eq(budgetReservations.jobId, jobId), eq(budgetReservations.state, 'held')))
      .returning({ id: budgetReservations.id });
    if (released.length > 0) await this.changed();
    return released.length > 0;
  }

  /**
   * The attempt posted: its slot counts for good. A slot given back earlier is taken again, as
   * `used` while no other attempt holds the post's live slot, else as `extra` (the post then has
   * two comments). Returns the slot's state, null for a job without one.
   */
  async use(jobId: string): Promise<'used' | 'extra' | null> {
    const tx = this.tenant.tx;
    const [reservation] = await tx
      .select({ id: budgetReservations.id, itemId: budgetReservations.itemId, state: budgetReservations.state })
      .from(budgetReservations)
      .where(eq(budgetReservations.jobId, jobId))
      .for('update');
    if (!reservation) return null;
    if (reservation.state === 'used' || reservation.state === 'extra') return reservation.state;
    let state: 'used' | 'extra' = 'used';
    if (reservation.state === 'released') {
      const [other] = await tx
        .select({ id: budgetReservations.id })
        .from(budgetReservations)
        .where(
          and(
            eq(budgetReservations.itemId, reservation.itemId),
            inArray(budgetReservations.state, ['held', 'used']),
            sql`${budgetReservations.id} <> ${reservation.id}`,
          ),
        )
        .limit(1);
      if (other) state = 'extra';
    }
    await tx.update(budgetReservations).set({ state, releasedAt: null }).where(eq(budgetReservations.id, reservation.id));
    await this.changed();
    return state;
  }

  changed(): Promise<void> {
    return notify(this.tenant.tx, { type: 'outreach.changed', workspaceId: this.tenant.workspaceId });
  }

  /** Why auto-post must not use the account now; null when it may. */
  async autoPostBlock(account: Pick<AccountRow, 'id' | 'platform' | 'createdAt'>, health: Pick<HealthRow, 'lockedAt'> | null, now: Date): Promise<AutoPostBlock | null> {
    const { rampUp } = await this.limitsOf(account.id, writePlatformOf(account));
    return this.blockOf(account, rampUp, health, now);
  }

  private blockOf(account: Pick<AccountRow, 'createdAt'>, rampUp: boolean, health: Pick<HealthRow, 'lockedAt'> | null, now: Date): AutoPostBlock | null {
    if (rampUpEnd(account.createdAt, rampUp, now) !== null) return 'ramp_up';
    if (health?.lockedAt && health.lockedAt.getTime() > now.getTime() - AUTO_POST_LOCK_COOLDOWN_DAYS * DAY_MS) return 'recent_lock';
    return null;
  }

  /** Every account's write budget, by platform then handle unless sorted; one page when `query.page` is set. */
  async budgets(query: OutreachBudgetQuery): Promise<OutreachBudgetList | OutreachBudgetPage> {
    const tx = this.tenant.tx;
    const now = this.now();
    const timeZone = await this.timeZone();
    const rows = await tx
      .select({ account: socialAccounts, health: accountHealth })
      .from(socialAccounts)
      .leftJoin(accountHealth, eq(accountHealth.socialAccountId, socialAccounts.id))
      .where(inArray(socialAccounts.platform, [...WRITE_PLATFORMS]))
      .orderBy(asc(socialAccounts.platform), asc(socialAccounts.handle));
    const items: OutreachBudget[] = [];
    for (const { account, health } of rows) items.push(await this.budgetOf(account, health, now, timeZone));
    const { platform } = query;
    const page = pageInMemory(items, query, budgetSort, [platform ? (b) => platform.includes(b.platform) : undefined]);
    return page;
  }

  async budget(accountId: string): Promise<OutreachBudget> {
    const [row] = await this.tenant.tx
      .select({ account: socialAccounts, health: accountHealth })
      .from(socialAccounts)
      .leftJoin(accountHealth, eq(accountHealth.socialAccountId, socialAccounts.id))
      .where(eq(socialAccounts.id, accountId));
    if (!row) throw new HubHttpError(404, 'NOT_FOUND', 'No such account in this workspace');
    return this.budgetOf(row.account, row.health, this.now(), await this.timeZone());
  }

  private async budgetOf(account: AccountRow, health: HealthRow | null, now: Date, timeZone: string): Promise<OutreachBudget> {
    const platform = writePlatformOf(account);
    const { limits, custom, rampUp } = await this.limitsOf(account.id, platform);
    const slots = await this.liveSlots({ accountId: account.id }, now);
    const day = localDay(timeZone, now);
    const lockedUntil = health?.lockedUntil && health.lockedUntil > now ? health.lockedUntil : null;
    const opensAt = await this.opensAfterRest(account);
    const notBefore = lockedUntil && opensAt ? (lockedUntil > opensAt ? lockedUntil : opensAt) : (lockedUntil ?? opensAt);
    const nextSlotAt = await this.nextSlot(account, now, timeZone, null, () => 0, notBefore);
    return {
      accountId: SocialAccountId.parse(account.id),
      platform,
      handle: account.handle,
      limits,
      custom,
      rampUp,
      rampUpUntil: rampUpEnd(account.createdAt, rampUp, now)?.toISOString() ?? null,
      lockedUntil: lockedUntil?.toISOString() ?? null,
      usedLastHour: slots.filter((t) => t.getTime() > now.getTime() - HOUR_MS && t <= now).length,
      usedToday: slots.filter((t) => t >= day.start && t < day.end).length,
      nextSlotAt: nextSlotAt?.toISOString() ?? null,
      autoPostBlocked: this.blockOf(account, rampUp, health, now),
    };
  }

  /**
   * Custom limits for one account (null: back to the platform defaults) and, when given, its
   * ramp-up switch (left out: unchanged), audited.
   */
  async setLimits(userId: string, memberId: string, accountId: string, input: WriteLimitsInput): Promise<OutreachBudget> {
    const tx = this.tenant.tx;
    const [account] = await tx.select({ id: socialAccounts.id, platform: socialAccounts.platform }).from(socialAccounts).where(eq(socialAccounts.id, accountId));
    if (!account) throw new HubHttpError(404, 'NOT_FOUND', 'No such account in this workspace');
    writePlatformOf(account);
    const [before] = await tx.select().from(writeLimits).where(eq(writeLimits.accountId, accountId)).for('update');
    const rampUp = input.rampUp ?? before?.rampUp ?? true;
    const limits = input.limits ?? { perHour: null, perDay: null, minGapMinutes: null, jitterMinutes: null };
    if (input.limits === null && rampUp) {
      // Both at their defaults: no row.
      await tx.delete(writeLimits).where(eq(writeLimits.accountId, accountId));
    } else {
      await tx
        .insert(writeLimits)
        .values({ accountId, workspaceId: this.tenant.workspaceId, ...limits, rampUp })
        .onConflictDoUpdate({ target: writeLimits.accountId, set: { ...limits, rampUp, updatedAt: sql`now()` } });
    }
    await recordAudit(tx, {
      workspaceId: this.tenant.workspaceId,
      actor: { type: 'user', id: userId },
      action: 'outreach.write_limits_updated',
      target: accountId,
      metadata: {
        memberId,
        before: customLimits(before),
        after: input.limits,
        rampUp: { before: before?.rampUp ?? true, after: rampUp },
      },
    });
    await this.changed();
    return this.budget(accountId);
  }
}
