import type { DecideAction, Lead } from '@gomfeed/contracts';

/** A member (or auto-post: null) decided on a lead; the change is not committed yet. */
export interface LeadDecided {
  workspaceId: string;
  lead: Lead;
  action: DecideAction;
  memberId: string | null;
}

/**
 * Where members see leads to approve and learn about decisions (the web app; chat bots later).
 * `decided` runs inside the decision's tenant transaction (`TenantTx`), so whatever a channel
 * writes or enqueues commits or rolls back with the decision.
 */
export interface ApprovalChannel {
  readonly name: string;
  decided(event: LeadDecided): Promise<void>;
}

/** Every `ApprovalChannel` the hub runs, in the order they are told. */
export const APPROVAL_CHANNELS = Symbol('APPROVAL_CHANNELS');
