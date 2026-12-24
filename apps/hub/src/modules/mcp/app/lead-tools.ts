import { Inject, Injectable } from '@nestjs/common';
import {
  DecideInput,
  LeadQuery,
  MCP_PAGE_MAX,
  type McpDraftUpdateInput,
  type McpLead,
  type McpLeadGetInput,
  type McpLeadList,
  type McpLeadListInput,
  type McpLeadMarkInput,
  type McpSourceList,
  type McpSourceListInput,
  type Source,
} from '@gomfeed/contracts';
import type { RuntimeConfig } from '../../../platform/config.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { HUB_CONFIG, type ApiKeyPrincipal } from '../../../platform/nest/tokens.ts';
import { LeadApproval, type ApprovalActor } from '../../approval/index.ts';
import { SourcesService } from '../../collect/index.ts';
import { ApiKeys } from '../../identity/index.ts';
import { LeadStore } from '../../leads/index.ts';
import { fullLead, listedLead } from './lead-view.ts';

/** A source without a label shows what it reads (group, keyword), else its kind. */
const labelOf = (source: Source): string => source.label ?? (Object.values(source.params).join(' ') || `${source.channel} ${source.action}`);

/** `source_list` pages by number; its cursor is the next page's. */
function pageOf(cursor: string | undefined): number {
  if (cursor === undefined) return 1;
  if (!/^[1-9]\d{0,3}$/.test(cursor)) throw new HubHttpError(400, 'BAD_INPUT', 'Invalid cursor');
  return Number(cursor);
}

/** What each tool does, in the tenant transaction of its call, through the services the web app uses. */
@Injectable()
export class LeadTools {
  private readonly webOrigin: string;

  constructor(
    private readonly tenant: TenantTx,
    private readonly leads: LeadStore,
    private readonly sources: SourcesService,
    private readonly approval: LeadApproval,
    private readonly keys: ApiKeys,
    @Inject(HUB_CONFIG) config: RuntimeConfig,
  ) {
    this.webOrigin = new URL(config.BETTER_AUTH_URL).origin;
  }

  private webUrl(leadId: string): string {
    return `${this.webOrigin}/w/${this.tenant.workspaceId}/leads/${leadId}`;
  }

  /**
   * The member as the approval rules see them. An assistant never takes a lead over from another
   * member, whatever the member's role would allow.
   */
  private actorOf(caller: ApiKeyPrincipal): ApprovalActor {
    return { memberId: caller.memberId, userId: caller.userId, mayTakeOver: false, admin: false, apiKeyId: caller.keyId };
  }

  async lead_list(caller: ApiKeyPrincipal, input: McpLeadListInput): Promise<McpLeadList> {
    const page = await this.leads.list(LeadQuery.parse(input), caller.memberId);
    return { items: page.items.map((lead) => listedLead(lead, this.webUrl(lead.id))), nextCursor: page.nextCursor };
  }

  async lead_get(caller: ApiKeyPrincipal, input: McpLeadGetInput): Promise<McpLead> {
    const { lead } = await this.leads.detail(input.id);
    return fullLead(lead, this.webUrl(lead.id), caller.memberId);
  }

  async source_list(_caller: ApiKeyPrincipal, input: McpSourceListInput): Promise<McpSourceList> {
    const page = pageOf(input.cursor);
    const listed = await this.sources.list({ page, perPage: MCP_PAGE_MAX, sort: { field: 'name', dir: 'asc' } });
    const total = 'total' in listed ? listed.total : listed.items.length;
    return {
      items: listed.items.map((source) => ({
        id: source.id,
        label: labelOf(source),
        channel: source.channel,
        enabled: source.enabled,
        lastRun: source.lastRun && {
          startedAt: source.lastRun.startedAt,
          finishedAt: source.lastRun.finishedAt,
          errorCode: source.lastRun.errorCode,
        },
      })),
      nextCursor: total > page * MCP_PAGE_MAX ? String(page + 1) : null,
    };
  }

  async draft_update(caller: ApiKeyPrincipal, input: McpDraftUpdateInput): Promise<McpLead> {
    const lead = await this.approval.editDraft(this.actorOf(caller), input.id, { version: input.version, text: input.text });
    return fullLead(lead, this.webUrl(lead.id), caller.memberId);
  }

  async lead_mark(caller: ApiKeyPrincipal, input: McpLeadMarkInput): Promise<McpLead> {
    await this.keys.spendMark(caller.keyId);
    // Named one by one: a decision added later is not reachable from here by itself.
    const decision =
      input.action === 'skip'
        ? DecideInput.parse({ action: 'skip', version: input.version })
        : DecideInput.parse({ action: 'posted_manually', version: input.version, ...(input.text !== undefined && { text: input.text }) });
    const lead = await this.approval.decide(this.actorOf(caller), input.id, decision);
    return fullLead(lead, this.webUrl(lead.id), caller.memberId);
  }
}
