import { Injectable } from '@nestjs/common';
import type { JobError, JobKind, JobState } from '@gomfeed/contracts';

/** A job that reached a terminal state through a result or the reaper. */
export interface FinishedJob {
  id: string;
  kind: JobKind;
  state: Extract<JobState, 'succeeded' | 'failed' | 'unknown'>;
  /** The agent that ran it; the account may have moved to another one meanwhile. */
  agentId: string;
  socialAccountId: string | null;
  /** The result payload of a succeeded job (e.g. `ReadFeedOutput`), as the agent sent it; null otherwise. */
  output: unknown | null;
  error: JobError | null;
}

/** A job a hook is told about. */
export interface JobRef {
  id: string;
  kind: JobKind;
  socialAccountId: string | null;
}

/** A job that ended `cancelled` before it touched the platform, and why. */
export interface CancelledJob extends JobRef {
  error: JobError;
}

/**
 * The last word on a write an agent is about to take: null runs it now; `refuse` cancels it (and
 * `jobCancelled` follows); `defer` leaves it queued until that instant, not leased, not cancelled.
 */
export type WriteAdmission = null | { refuse: JobError } | { defer: Date };

/** Where a social account's jobs run right now. */
export type AccountAssignment = { agentId: string; profile: string } | 'unassigned' | 'deleted';

export interface AgentHookHandlers {
  /** The agent was revoked: whatever is assigned to it must be released. */
  agentRevoked?(agentId: string): Promise<void>;
  /**
   * True while something not yet settled hangs on one of the agent's jobs (a write nobody resolved):
   * deleting the agent, and its jobs with it, would leave that stuck for good.
   */
  holdsAgent?(agentId: string): Promise<boolean>;
  jobFinished?(job: FinishedJob): Promise<void>;
  /** After every `jobFinished` handler: for a lock that must be the last one the transaction takes. */
  jobRecorded?(job: FinishedJob): Promise<void>;
  /** The current assignment of a social account, read in the caller's tenant transaction. */
  accountAssignment?(socialAccountId: string): Promise<AccountAssignment>;
  /** A queued write an agent is about to take (still queued, row locked). The last check before anything is posted. */
  admitWrite?(job: JobRef): Promise<WriteAdmission>;
  /** Queued writes past their deadline, to be cancelled by the reaper (`jobCancelled` follows). */
  expiredWrites?(): Promise<string[]>;
  /** The agent started the job (each `start`, so the handler must be idempotent). */
  jobStarted?(job: JobRef): Promise<void>;
  jobCancelled?(job: CancelledJob): Promise<void>;
  /**
   * The real outcome of a write that was `unknown` arrived late. Account health already counted
   * the run, so this is not a `jobFinished`.
   */
  writeSettled?(job: FinishedJob): Promise<void>;
}

/**
 * Lets modules that build on agents (social accounts) react to agent events without the agents
 * module importing them. Handlers run in the caller's tenant transaction (`TenantTx.tx`), so
 * their writes commit or roll back with the event; a throwing handler fails the whole action.
 */
@Injectable()
export class AgentHooks {
  private readonly handlers: AgentHookHandlers[] = [];

  register(handlers: AgentHookHandlers): void {
    this.handlers.push(handlers);
  }

  async agentRevoked(agentId: string): Promise<void> {
    for (const handler of this.handlers) await handler.agentRevoked?.(agentId);
  }

  async holdsAgent(agentId: string): Promise<boolean> {
    for (const handler of this.handlers) if (await handler.holdsAgent?.(agentId)) return true;
    return false;
  }

  async jobFinished(job: FinishedJob): Promise<void> {
    for (const handler of this.handlers) await handler.jobFinished?.(job);
    for (const handler of this.handlers) await handler.jobRecorded?.(job);
  }

  /** The first refusal or deferral of any handler; null when all admit the write now. */
  async admitWrite(job: JobRef): Promise<WriteAdmission> {
    for (const handler of this.handlers) {
      const admission = await handler.admitWrite?.(job);
      if (admission) return admission;
    }
    return null;
  }

  async expiredWrites(): Promise<string[]> {
    const ids: string[] = [];
    for (const handler of this.handlers) ids.push(...((await handler.expiredWrites?.()) ?? []));
    return ids;
  }

  async jobStarted(job: JobRef): Promise<void> {
    for (const handler of this.handlers) await handler.jobStarted?.(job);
  }

  async jobCancelled(job: CancelledJob): Promise<void> {
    for (const handler of this.handlers) await handler.jobCancelled?.(job);
  }

  async writeSettled(job: FinishedJob): Promise<void> {
    for (const handler of this.handlers) await handler.writeSettled?.(job);
  }

  /**
   * Answered by the first handler that knows accounts. Null when no module registered one (an
   * app without accounts has no jobs that belong to an account).
   */
  async accountAssignment(socialAccountId: string): Promise<AccountAssignment | null> {
    for (const handler of this.handlers) {
      if (handler.accountAssignment) return handler.accountAssignment(socialAccountId);
    }
    return null;
  }
}
