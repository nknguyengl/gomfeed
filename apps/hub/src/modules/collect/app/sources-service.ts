import { Injectable } from '@nestjs/common';
import {
  Source,
  SystemSourceSummary,
  SourceRun,
  type CreateSourceInput,
  type SourceList,
  type SourcePage,
  type SourceQuery,
  type SourceRunList,
  type UpdateSourceInput,
} from '@gomfeed/contracts';
import { desc, eq, sql } from 'drizzle-orm';
import { recordAudit } from '../../../platform/audit.ts';
import { pageInMemory, timeOf, type InMemorySort } from '../../../platform/paging.ts';
import { matchesText } from '../../../platform/text-match.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { SocialAccounts } from '../../accounts/index.ts';
import { sqlStateOf, UNIQUE_VIOLATION } from '../../agents/index.ts';
import { canonicalParams, checkSourceSpec, isSystemOnly, memberReadMessage } from '../domain/source-rules.ts';
import { poolSubscriptions, runs, sources } from '../schema.ts';

type SourceRow = typeof sources.$inferSelect;
type RunRow = typeof runs.$inferSelect;

const RUN_LIST_MAX = 50;

/** What a source reads (group, keyword, subreddit, …); empty for a feed. */
const targetOf = (source: Source): string => Object.values(source.params).join(' ');

/** The name a source shows: its label, else its target, else its channel and action. */
const nameOf = (source: Source): string => source.label ?? (targetOf(source) || `${source.channel} ${source.action}`);

const sourceSort: InMemorySort<Source, NonNullable<SourceQuery['sort']>['field']> = {
  id: (s) => s.id,
  name: nameOf,
  everyMinutes: (s) => s.everyMinutes,
  itemCount: (s) => s.itemCount,
  nextRunAt: (s) => timeOf(s.nextRunAt),
};

const notFound = () => new HubHttpError(404, 'NOT_FOUND', 'No such source in this workspace');
const badInput = (message: string) => new HubHttpError(400, 'BAD_INPUT', message);

export function toSourceRun(run: RunRow): SourceRun {
  return SourceRun.parse({
    id: run.id,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
    jobId: run.jobId,
    fetched: run.fetched,
    new: run.new,
    updated: run.updated,
    errorCode: run.errorCode,
    errorMessage: memberReadMessage(run.errorMessage),
    warnings: run.warnings,
  });
}

/** Sources of the current workspace: validated against the channel catalog and the account rules. */
@Injectable()
export class SourcesService {
  constructor(
    private readonly tenant: TenantTx,
    private readonly accounts: SocialAccounts,
  ) {}

  private async audit(action: string, userId: string, target: string, metadata: Record<string, unknown> = {}): Promise<void> {
    await recordAudit(this.tenant.tx, {
      workspaceId: this.tenant.workspaceId,
      actor: { type: 'user', id: userId },
      action,
      target,
      metadata,
    });
  }

  async load(id: string, lock = false): Promise<SourceRow> {
    const query = this.tenant.tx.select().from(sources).where(eq(sources.id, id));
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw notFound();
    return row;
  }

  /** An `account` source reads with an account of its own platform; a `public` source reads anonymously. */
  private async checkAccount(channel: string, backend: string, socialAccountId: string | null | undefined): Promise<void> {
    if (backend === 'public') {
      if (socialAccountId) throw badInput('A public source reads without an account; it takes no social account');
      return;
    }
    if (!socialAccountId) throw badInput('A source read with an account needs the social account whose profile reads it');
    const platform = await this.accounts.platformOf(socialAccountId);
    if (platform === null) throw badInput('No such social account in this workspace');
    if (platform !== channel) throw badInput(`The account is a ${platform} account, the source reads ${channel}`);
  }

  /** The workspace's sources, by channel then creation unless sorted; one page when `query.page` is set. */
  async list(query: SourceQuery): Promise<SourceList | SourcePage> {
    const tx = this.tenant.tx;
    const rows = await tx.select().from(sources).orderBy(sources.channel, sources.createdAt, sources.id);
    const lastRuns = await tx
      .selectDistinctOn([runs.sourceId])
      .from(runs)
      .orderBy(runs.sourceId, desc(runs.startedAt), desc(runs.id));
    const counts = await tx.execute<{ source_id: string; n: number }>(
      sql`select source_id, count(*)::int as n from item_sources group by source_id`,
    );
    const settings = await tx.execute<{ cutover_done: boolean }>(
      sql`select cutover_done from workspace_settings where workspace_id = ${this.tenant.workspaceId}`,
    );
    const lastBySource = new Map(lastRuns.map((r) => [r.sourceId, r]));
    const countBySource = new Map(counts.rows.map((r) => [r.source_id, r.n]));
    const items = rows.map((s) => {
      const last = lastBySource.get(s.id);
      return Source.parse({
        id: s.id,
        channel: s.channel,
        action: s.action,
        params: s.params,
        backend: s.backend,
        socialAccountId: s.socialAccountId,
        everyMinutes: s.everyMinutes,
        maxItems: s.maxItems,
        enabled: s.enabled,
        label: s.label,
        nextRunAt: s.nextRunAt?.toISOString() ?? null,
        failCount: s.failCount,
        emptyCount: s.emptyCount,
        lastRun: last ? toSourceRun(last) : null,
        itemCount: countBySource.get(s.id) ?? 0,
        createdAt: s.createdAt.toISOString(),
      });
    });
    const { q, enabled, channel } = query;
    const page = pageInMemory(items, query, sourceSort, [
      q ? (s) => matchesText([s.label, targetOf(s), s.channel, s.action], q) : undefined,
      enabled === undefined ? undefined : (s) => s.enabled === enabled,
      channel ? (s) => channel.includes(s.channel) : undefined,
    ]);
    return { ...page, collecting: settings.rows[0]?.cutover_done ?? false };
  }

  /**
   * What the system reads for the workspace's industry, by kind only: the catalog sources it has
   * not opted out of, and how many have been read.
   */
  async systemSummary(): Promise<SystemSourceSummary> {
    const tx = this.tenant.tx;
    const [industry] = (
      await tx.execute<{ name_vi: string; name_en: string }>(sql`
        select i.name_vi, i.name_en from lead_settings ls join industries i on i.id = ls.industry_id where i.status = 'approved'`)
    ).rows;
    if (!industry) return { industry: null, kinds: [], lastDeliveredAt: null };
    const kinds = await tx.execute<{ channel: string; action: string; sources: number; ready: number }>(sql`select channel, action, sources, ready from lookup.pool_summary()`);
    const [subscription] = await tx.select({ lastDeliveredAt: poolSubscriptions.lastDeliveredAt }).from(poolSubscriptions);
    return SystemSourceSummary.parse({
      industry: { nameVi: industry.name_vi, nameEn: industry.name_en },
      kinds: kinds.rows.filter((k) => k.sources > 0).map((k) => ({ channel: k.channel, action: k.action, count: k.sources, ready: k.ready })),
      lastDeliveredAt: subscription?.lastDeliveredAt?.toISOString() ?? null,
    });
  }

  /** Kinds only the system reads are refused. */
  async create(userId: string, input: CreateSourceInput): Promise<string> {
    const spec = checkSourceSpec(input);
    if (!spec.ok) throw badInput(spec.message);
    if (isSystemOnly(input.channel, input.action)) throw badInput(`${input.channel} ${input.action} is a source only the system reads`);
    await this.checkAccount(input.channel, input.backend, input.socialAccountId);
    let row: { id: string } | undefined;
    try {
      [row] = await this.tenant.tx
        .insert(sources)
        .values({
          workspaceId: this.tenant.workspaceId,
          channel: input.channel,
          action: input.action,
          params: canonicalParams(spec.params),
          backend: input.backend,
          socialAccountId: input.socialAccountId ?? null,
          everyMinutes: input.everyMinutes,
          maxItems: input.maxItems,
          label: input.label ?? null,
        })
        .returning({ id: sources.id });
    } catch (err) {
      if (sqlStateOf(err) === UNIQUE_VIOLATION) throw new HubHttpError(409, 'BAD_INPUT', 'The workspace already has this source');
      throw err;
    }
    await this.audit('source.created', userId, row!.id, { channel: input.channel, action: input.action, backend: input.backend });
    return row!.id;
  }

  async update(userId: string, id: string, patch: UpdateSourceInput): Promise<void> {
    const source = await this.load(id, true);
    if (patch.socialAccountId !== undefined) await this.checkAccount(source.channel, source.backend, patch.socialAccountId);
    await this.tenant.tx
      .update(sources)
      .set({
        everyMinutes: patch.everyMinutes,
        maxItems: patch.maxItems,
        enabled: patch.enabled,
        label: patch.label,
        socialAccountId: patch.socialAccountId,
        // A source switched back on runs at the next tick, not after its old backoff.
        ...(patch.enabled === true && !source.enabled ? { nextRunAt: sql`now()`, failCount: 0, suspectCount: 0 } : {}),
      })
      .where(eq(sources.id, id));
    await this.audit('source.updated', userId, id, { fields: Object.keys(patch).filter((k) => patch[k as keyof UpdateSourceInput] !== undefined) });
  }

  /** Runs and links go with the source; items stay (another source may have read them too). */
  async remove(userId: string, id: string): Promise<void> {
    await this.load(id, true);
    await this.tenant.tx.delete(sources).where(eq(sources.id, id));
    await this.audit('source.deleted', userId, id);
  }

  async runs(id: string): Promise<SourceRunList> {
    await this.load(id);
    const rows = await this.tenant.tx
      .select()
      .from(runs)
      .where(eq(runs.sourceId, id))
      .orderBy(desc(runs.startedAt), desc(runs.id))
      .limit(RUN_LIST_MAX);
    return { items: rows.map(toSourceRun) };
  }
}
