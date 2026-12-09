import { Controller, Get, Inject, Req, Sse, type MessageEvent } from '@nestjs/common';
import type { SignalSnapshot } from '@gomfeed/contracts';
import type { Request } from 'express';
import { concatMap, endWith, filter, ignoreElements, interval, map, merge, share, takeUntil, timer, type Observable } from 'rxjs';
import { STREAM_MAX_MS, STREAM_RECHECK_MS } from '../../../../platform/nest/events-controller.ts';
import { SystemScoped } from '../../../../platform/nest/scope-decorators.ts';
import type { HubRequest } from '../../../../platform/nest/tenant-guard.ts';
import { SESSION_RESOLVER, SYSTEM_ADMIN_CHECK, type SessionResolver, type SystemAdminCheck } from '../../../../platform/nest/tokens.ts';
import { SignalFeed } from '../../app/signal-feed.ts';
import type { SystemSignals } from '../../system-signal-reads.ts';
import { SYSTEM_SIGNALS } from './identity-tokens.ts';

/** Keep-alive event so proxies do not cut an idle stream (as on the workspace stream). */
const PING_MS = 25_000;

/**
 * The signal room: `GET /api/system/signals` reads every number of the screen at once, and
 * `GET /api/system/signals/events` streams each signal as it commits. Reading is not audited: the
 * screen carries counts, codes and names, no email nor any workspace's content.
 */
@Controller('api/system/signals')
@SystemScoped()
export class SystemSignalsController {
  constructor(
    @Inject(SYSTEM_SIGNALS) private readonly signals: SystemSignals,
    private readonly feed: SignalFeed,
    @Inject(SESSION_RESOLVER) private readonly resolveSession: SessionResolver,
    @Inject(SYSTEM_ADMIN_CHECK) private readonly isSystemAdmin: SystemAdminCheck,
  ) {}

  @Get()
  snapshot(): Promise<SignalSnapshot> {
    return this.signals.snapshot();
  }

  /**
   * Ends when a periodic re-check finds the session gone or the user no longer a system admin,
   * after an hour (EventSource reconnects through the guard), and on shutdown.
   */
  @Sse('events')
  events(@Req() req: Request & HubRequest): Observable<MessageEvent> {
    const userId = req.session!.userId;
    const events = this.feed.stream().pipe(
      map((message): MessageEvent => ({ data: message })),
      share(),
    );
    const ended = events.pipe(ignoreElements(), endWith(null));
    const revoked = interval(STREAM_RECHECK_MS).pipe(
      concatMap(() => this.recheck(req, userId)),
      filter((allowed) => !allowed),
    );
    const pings = interval(PING_MS).pipe(map((): MessageEvent => ({ type: 'ping', data: '' })));
    return merge(events, pings).pipe(takeUntil(merge(ended, revoked, timer(STREAM_MAX_MS))));
  }

  private async recheck(req: Request, userId: string): Promise<boolean> {
    try {
      const session = await this.resolveSession(req.headers);
      return session !== null && session.userId === userId && this.isSystemAdmin(userId);
    } catch {
      // A transient database error should not cut the stream; the next check decides.
      return true;
    }
  }
}
