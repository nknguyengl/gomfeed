import type { Tx } from '../../../platform/db/with-tenant.ts';
import type { Logger } from '../../../platform/logger.ts';

export interface MemberRemovedEvent {
  workspaceId: string;
  memberId: string;
  userId: string;
}

export type MemberRemovedHandler = (event: MemberRemovedEvent) => Promise<void>;

export interface WorkspaceCreatedEvent {
  workspaceId: string;
  /** The account that created it, its owner. */
  userId: string;
}

export type WorkspaceCreatedHandler = (event: WorkspaceCreatedEvent) => void;

/** Runs in the workspace's tenant transaction before the member row is deleted. */
export type MemberLeavingHandler = (tx: Tx, event: MemberRemovedEvent) => Promise<void>;

/**
 * In-process identity events. Other modules subscribe (the agents module revokes the member's
 * agents; chat bots unlink later). Handlers run one after another; a failing handler is logged and does
 * not stop the others. The durable record is the `member.removed` audit row written before the
 * event, which a subscriber can reconcile against after a crash.
 */
export interface IdentityEvents {
  onMemberRemoved(handler: MemberRemovedHandler): () => void;
  emitMemberRemoved(event: MemberRemovedEvent): Promise<void>;
  /**
   * Before a member is removed: rows of other modules that must not outlive the membership as they
   * are (a claim on a lead) are let go in one transaction. A failing handler refuses the removal.
   */
  onMemberLeaving(handler: MemberLeavingHandler): () => void;
  emitMemberLeaving(tx: Tx, event: MemberRemovedEvent): Promise<void>;
  /** After a new workspace is committed. A failing handler is logged; the workspace stays. */
  onWorkspaceCreated(handler: WorkspaceCreatedHandler): () => void;
  emitWorkspaceCreated(event: WorkspaceCreatedEvent): void;
}

export function createIdentityEvents(logger: Logger): IdentityEvents {
  const handlers = new Set<MemberRemovedHandler>();
  const leavingHandlers = new Set<MemberLeavingHandler>();
  const createdHandlers = new Set<WorkspaceCreatedHandler>();
  return {
    onWorkspaceCreated(handler) {
      createdHandlers.add(handler);
      return () => createdHandlers.delete(handler);
    },
    emitWorkspaceCreated(event) {
      for (const handler of createdHandlers) {
        try {
          handler(event);
        } catch (err) {
          logger.error({ err, event: 'workspace.created', workspaceId: event.workspaceId }, 'workspace.created handler failed');
        }
      }
    },
    onMemberLeaving(handler) {
      leavingHandlers.add(handler);
      return () => leavingHandlers.delete(handler);
    },
    async emitMemberLeaving(tx, event) {
      for (const handler of leavingHandlers) await handler(tx, event);
    },
    onMemberRemoved(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    async emitMemberRemoved(event) {
      for (const handler of handlers) {
        try {
          await handler(event);
        } catch (err) {
          logger.error({ err, event: 'member.removed', workspaceId: event.workspaceId }, 'member.removed handler failed');
        }
      }
    },
  };
}
