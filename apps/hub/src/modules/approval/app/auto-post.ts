import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type pg from 'pg';
import type { TenantDb } from '../../../platform/db/with-tenant.ts';
import type { ScheduleContext } from '../../../platform/jobs.ts';
import type { Logger } from '../../../platform/logger.ts';
import { APP_POOL, TENANT_DB } from '../../../platform/nest/db-tokens.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { LOGGER } from '../../../platform/nest/tokens.ts';
import { accountHealth, socialAccounts } from '../../accounts/system.ts';
import { items } from '../../collect/system.ts';
import { leads } from '../../leads/index.ts';
import { autoPostSkips, outreachAutoAccounts, outreachSettings, WriteBudget } from '../../outreach/index.ts';
import { LeadApproval } from './lead-approval.ts';

/** Leads auto-posted per workspace and tick at most; the budget spreads them over time anyway. */
const AUTO_POST_BATCH = 20;

interface Candidate {
  leadId: string;
  version: number;
  accountId: string;
}

export interface AutoPostSummary {
  approved: number;
  skipped: number;
  failed: number;
}

/**
 * Auto-post (off unless a workspace turned it on): approves drafted leads nobody holds that score
 * at least the threshold, never one whose draft an assistant changed and no person looked at since, through `LeadApproval.decideAuto` with the platform's auto account,
 * skipping accounts in ramp-up or locked lately. Each lead is its own transaction, so one refusal
 * leaves the others alone: a duplicate or a draft that cannot be posted (a line break on
 * Facebook or Threads) is remembered for the lead's version (not tried again until it changes); no slot ends the account's turn; the lead stays `drafted`.
 */
@Injectable()
export class AutoPoster {
  constructor(
    @Inject(APP_POOL) private readonly pool: pg.Pool,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly tenant: TenantTx,
    private readonly approval: LeadApproval,
    private readonly budget: WriteBudget,
  ) {}

  /** Without a context (tests, manual runs) each step gets its own tenant transaction on the app pool. */
  async run(context?: ScheduleContext): Promise<AutoPostSummary> {
    const withTenant: ScheduleContext['withTenant'] =
      context?.withTenant ?? ((workspaceId, fn) => this.tenantDb.withTenant(workspaceId, (tx) => this.tenant.run(workspaceId, tx, () => fn(tx))));
    const total: AutoPostSummary = { approved: 0, skipped: 0, failed: 0 };
    // better-auth's organization table has no RLS; it is the list of workspaces (deleted ones are gone).
    const { rows } = await this.pool.query<{ id: string }>('select id from organization where deleted_at is null order by id');
    for (const { id } of rows) {
      try {
        const candidates = await withTenant(id, () => this.candidates());
        const spent = new Set<string>();
        for (const candidate of candidates) {
          if (spent.has(candidate.accountId)) continue;
          const outcome = await this.post(id, candidate, withTenant);
          if (outcome === 'approved') total.approved++;
          else if (outcome === 'skipped') total.skipped++;
          else {
            total.failed++;
            if (outcome === 'account_spent') spent.add(candidate.accountId);
          }
        }
      } catch (err) {
        this.logger.error({ err, workspaceId: id }, 'auto-post failed for a workspace');
      }
    }
    return total;
  }

  /** Drafted leads to auto-post now, with the account to post each with; none while auto-post is off. */
  private async candidates(): Promise<Candidate[]> {
    const tx = this.tenant.tx;
    const [settings] = await tx.select().from(outreachSettings);
    if (!settings?.autoPostEnabled) return [];
    const now = this.budget.now();
    const accounts = await tx
      .select({ platform: outreachAutoAccounts.platform, account: socialAccounts, health: accountHealth })
      .from(outreachAutoAccounts)
      .innerJoin(socialAccounts, eq(socialAccounts.id, outreachAutoAccounts.accountId))
      .leftJoin(accountHealth, eq(accountHealth.socialAccountId, socialAccounts.id));
    const usable = new Map<string, string>();
    for (const a of accounts) if ((await this.budget.autoPostBlock(a.account, a.health, now)) === null) usable.set(a.platform, a.account.id);
    if (usable.size === 0) return [];
    const rows = await tx
      .select({ leadId: leads.id, version: leads.version, channel: items.channel })
      .from(leads)
      .innerJoin(items, eq(items.id, leads.itemId))
      .leftJoin(autoPostSkips, and(eq(autoPostSkips.leadId, leads.id), eq(autoPostSkips.leadVersion, leads.version)))
      .where(
        and(
          eq(leads.status, 'drafted'),
          isNull(leads.assigneeMemberId),
          isNotNull(leads.draftText),
          eq(leads.draftNeedsReview, false),
          gte(leads.score, settings.autoPostThreshold),
          inArray(items.channel, [...usable.keys()]),
          isNull(autoPostSkips.leadId),
        ),
      )
      .orderBy(desc(leads.score), asc(leads.detectedAt))
      .limit(AUTO_POST_BATCH);
    return rows.flatMap((row) => {
      const accountId = usable.get(row.channel);
      return accountId ? [{ leadId: row.leadId, version: row.version, accountId }] : [];
    });
  }

  private async post(
    workspaceId: string,
    candidate: Candidate,
    withTenant: ScheduleContext['withTenant'],
  ): Promise<'approved' | 'skipped' | 'account_spent' | 'refused'> {
    try {
      await withTenant(workspaceId, () => this.approval.decideAuto(candidate.leadId, candidate.accountId));
      return 'approved';
    } catch (err) {
      if (!(err instanceof HubHttpError)) throw err;
      // Refusals of this draft itself: skipped until the draft changes (a new lead version).
      if (err.code === 'DUPLICATE' || err.code === 'BAD_INPUT') {
        await withTenant(workspaceId, (tx) =>
          tx
            .insert(autoPostSkips)
            .values({ workspaceId, leadId: candidate.leadId, leadVersion: candidate.version, reason: err.message })
            .onConflictDoUpdate({ target: autoPostSkips.leadId, set: { leadVersion: candidate.version, reason: err.message, at: sql`now()` } }),
        );
        return 'skipped';
      }
      this.logger.info({ workspaceId, leadId: candidate.leadId, code: err.code }, 'auto-post left a lead drafted');
      return ['BUDGET_EXHAUSTED', 'CHECKPOINT', 'AGENT_OFFLINE', 'WRITES_OFF'].includes(err.code) ? 'account_spent' : 'refused';
    }
  }
}
