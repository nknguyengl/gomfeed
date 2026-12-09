// Keeps the lease of the running job alive. `cancel: true` or a 409 aborts the job; a 401 too.
import { HEARTBEAT_SECONDS } from '@gomfeed/contracts/agent';
import { isLeaseConflict, isUnauthorized, type HubClient } from './hub-client.ts';
import { errorMessage } from './agent-error.ts';

/** Why a job was aborted; the executor turns it into the result (or no result at all). */
export type AbortReason = 'cancelled' | 'lease-lost' | 'revoked' | 'shutdown';

export class JobAbort extends Error {
  readonly reason: AbortReason;
  constructor(reason: AbortReason) {
    super(`job aborted: ${reason}`);
    this.name = 'JobAbort';
    this.reason = reason;
  }
}

export const abortReasonOf = (signal: AbortSignal): AbortReason | null => (signal.reason instanceof JobAbort ? signal.reason.reason : signal.aborted ? 'shutdown' : null);

export interface HeartbeatOptions {
  client: HubClient;
  jobId: string;
  leaseToken: string;
  /** Aborted with a JobAbort when the hub cancels the job or the lease is lost. */
  controller: AbortController;
  intervalMs?: number;
  log?: (msg: string) => void;
}

export interface Heartbeat {
  stop(): void;
}

export function startHeartbeat(opts: HeartbeatOptions): Heartbeat {
  const intervalMs = opts.intervalMs ?? HEARTBEAT_SECONDS * 1000;
  const inFlight = new AbortController();
  let busy = false;
  let stopped = false;

  const beat = async () => {
    if (busy || stopped || opts.controller.signal.aborted) return;
    busy = true;
    try {
      const lease = await opts.client.heartbeat(opts.jobId, opts.leaseToken, inFlight.signal);
      if (lease.cancel && !stopped) opts.controller.abort(new JobAbort('cancelled'));
    } catch (err) {
      if (stopped) return;
      if (isLeaseConflict(err)) opts.controller.abort(new JobAbort('lease-lost'));
      else if (isUnauthorized(err)) opts.controller.abort(new JobAbort('revoked'));
      // Anything else: keep going; the lease (90 s) outlives two missed heartbeats.
      else opts.log?.(`heartbeat for job ${opts.jobId} failed: ${errorMessage(err)}`);
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(() => void beat(), intervalMs);
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
      inFlight.abort();
    },
  };
}
