import { Controller, Inject, Req, Sse, type MessageEvent } from '@nestjs/common';
import type { Request } from 'express';
import { concatMap, endWith, filter, ignoreElements, interval, map, merge, share, takeUntil, timer, type Observable } from 'rxjs';
import { NotifyHub } from './notify-hub.ts';
import { TenantOnly } from './scope-decorators.ts';
import {
  MEMBERSHIP_RESOLVER,
  SESSION_RESOLVER,
  type HubRequestFields,
  type MembershipResolver,
  type SessionResolver,
} from './tokens.ts';

/** How often an open stream re-checks that the session is valid and the user is still a member. */
export const STREAM_RECHECK_MS = 60_000;
/** Streams end after this; EventSource reconnects and passes the guard again. */
export const STREAM_MAX_MS = 60 * 60_000;
/** Keep-alive event (ignored by the SPA) so proxies do not cut an idle stream. */
const PING_MS = 25_000;

/**
 * `GET /api/w/:ws/events`: server-sent hub events of one workspace. No transaction is held open;
 * events carry ids only and the SPA refetches through the normal API. A stream ends when the user
 * is removed from the workspace, when a periodic re-check fails, after an hour, and on shutdown.
 */
@Controller('api/w/:ws')
export class EventsController {
  constructor(
    private readonly hub: NotifyHub,
    @Inject(SESSION_RESOLVER) private readonly resolveSession: SessionResolver,
    @Inject(MEMBERSHIP_RESOLVER) private readonly resolveMembership: MembershipResolver,
  ) {}

  @Sse('events')
  @TenantOnly()
  events(@Req() req: Request & HubRequestFields): Observable<MessageEvent> {
    const tenant = req.tenant!;
    const userId = tenant.userId!;
    // Ends on the user's own member.removed and on shutdown; shared so the end can stop the pings.
    const events = this.hub.stream(tenant.workspaceId, userId).pipe(
      map((event): MessageEvent => ({ data: event })),
      share(),
    );
    const ended = events.pipe(ignoreElements(), endWith(null));
    const revoked = interval(STREAM_RECHECK_MS).pipe(
      concatMap(() => this.recheck(req, userId, tenant.workspaceId)),
      filter((allowed) => !allowed),
    );
    const pings = interval(PING_MS).pipe(map((): MessageEvent => ({ type: 'ping', data: '' })));
    return merge(events, pings).pipe(takeUntil(merge(ended, revoked, timer(STREAM_MAX_MS))));
  }

  private async recheck(req: Request, userId: string, workspaceId: string): Promise<boolean> {
    try {
      const session = await this.resolveSession(req.headers);
      if (!session || session.userId !== userId) return false;
      return (await this.resolveMembership(userId, workspaceId)) !== null;
    } catch {
      // A transient database error should not cut every stream; the next check decides.
      return true;
    }
  }
}
