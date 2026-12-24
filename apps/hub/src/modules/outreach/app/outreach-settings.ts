import { Injectable } from '@nestjs/common';
import {
  DEFAULT_AUTO_POST_THRESHOLD,
  DEFAULT_OUTREACH_HOURS,
  isWritePlatform,
  OutreachSettings,
  type OutreachSettingsInput,
} from '@gomfeed/contracts';
import { asc, inArray, sql } from 'drizzle-orm';
import { recordAudit } from '../../../platform/audit.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { socialAccounts } from '../../accounts/system.ts';
import { outreachAutoAccounts, outreachSettings } from '../schema.ts';
import { WriteBudget } from './write-budget.ts';

/** The member changing the settings. */
export interface SettingsActor {
  userId: string;
  memberId: string;
}

/** Outreach settings of the workspace: posting hours and auto-post (off until the ToS risk is accepted). */
@Injectable()
export class OutreachSettingsStore {
  constructor(
    private readonly tenant: TenantTx,
    private readonly budget: WriteBudget,
  ) {}

  async get(): Promise<OutreachSettings> {
    const tx = this.tenant.tx;
    const [row] = await tx.select().from(outreachSettings);
    const accounts = await tx.select({ accountId: outreachAutoAccounts.accountId }).from(outreachAutoAccounts).orderBy(asc(outreachAutoAccounts.platform));
    return OutreachSettings.parse({
      activeHours: row ? [row.activeHoursStart, row.activeHoursEnd] : DEFAULT_OUTREACH_HOURS,
      autoPost: {
        enabled: row?.autoPostEnabled ?? false,
        threshold: row?.autoPostThreshold ?? DEFAULT_AUTO_POST_THRESHOLD,
        accounts: accounts.map((a) => a.accountId),
      },
      tosAcceptedBy: row?.tosAcceptedBy ?? null,
      tosAcceptedAt: row?.tosAcceptedAt?.toISOString() ?? null,
      updatedAt: row?.updatedAt.toISOString() ?? null,
    });
  }

  /**
   * Replaces the settings. Auto-post accounts must be accounts of the workspace, one per platform;
   * turning auto-post on needs the ToS risk accepted, now or before (400 `BAD_INPUT`). Audited,
   * the ToS acceptance on its own the first time.
   */
  async put(actor: SettingsActor, input: OutreachSettingsInput): Promise<OutreachSettings> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const ids = [...new Set(input.autoPost.accounts)];
    const accounts = ids.length === 0 ? [] : await tx.select({ id: socialAccounts.id, platform: socialAccounts.platform }).from(socialAccounts).where(inArray(socialAccounts.id, ids));
    if (accounts.length !== ids.length) throw new HubHttpError(400, 'BAD_INPUT', 'An auto-post account is not an account of this workspace');
    if (accounts.some((a) => !isWritePlatform(a.platform))) throw new HubHttpError(400, 'BAD_INPUT', 'TikTok accounts do not post: auto-post cannot use them');
    const platforms = new Set(accounts.map((a) => a.platform));
    if (platforms.size !== accounts.length) throw new HubHttpError(400, 'BAD_INPUT', 'Auto-post takes at most one account per platform');

    const [before] = await tx.select().from(outreachSettings).for('update');
    const acceptsNow = input.acceptTos === true && !before?.tosAcceptedAt;
    if (input.autoPost.enabled && !before?.tosAcceptedAt && !acceptsNow) {
      throw new HubHttpError(400, 'BAD_INPUT', 'Turning auto-post on needs the ToS risk accepted');
    }
    const tos = acceptsNow ? { tosAcceptedBy: actor.memberId, tosAcceptedAt: sql`now()` } : {};
    // Postgres checks the proposed row before it looks for the conflict, so it has to carry the
    // acceptance on record too: auto-post without one breaks the table's check.
    const onRecord = before ? { tosAcceptedBy: before.tosAcceptedBy, tosAcceptedAt: before.tosAcceptedAt } : {};
    const values = {
      activeHoursStart: input.activeHours[0],
      activeHoursEnd: input.activeHours[1],
      autoPostEnabled: input.autoPost.enabled,
      autoPostThreshold: input.autoPost.threshold,
      updatedAt: sql`now()`,
    };
    await tx
      .insert(outreachSettings)
      .values({ workspaceId, ...values, ...onRecord, ...tos })
      .onConflictDoUpdate({ target: outreachSettings.workspaceId, set: { ...values, ...tos } });
    await tx.delete(outreachAutoAccounts);
    if (accounts.length > 0) {
      await tx.insert(outreachAutoAccounts).values(accounts.map((a) => ({ workspaceId, platform: a.platform, accountId: a.id })));
    }

    if (acceptsNow) {
      await recordAudit(tx, {
        workspaceId,
        actor: { type: 'user', id: actor.userId },
        action: 'outreach.tos_accepted',
        target: workspaceId,
        metadata: { memberId: actor.memberId },
      });
    }
    await recordAudit(tx, {
      workspaceId,
      actor: { type: 'user', id: actor.userId },
      action: 'outreach.settings_updated',
      target: workspaceId,
      metadata: {
        memberId: actor.memberId,
        activeHours: input.activeHours,
        autoPost: { enabled: input.autoPost.enabled, threshold: input.autoPost.threshold, accounts: ids },
        before: before
          ? { activeHours: [before.activeHoursStart, before.activeHoursEnd], autoPostEnabled: before.autoPostEnabled, threshold: before.autoPostThreshold }
          : null,
      },
    });
    await this.budget.changed();
    return this.get();
  }
}
