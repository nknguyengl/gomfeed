import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { HubHttpError } from '../../../../platform/nest/error-filter.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { RateLimiter } from '../../../../platform/rate-limiter.ts';

/** Back-office writes one admin may make per minute before the next answers 429. */
const SYSTEM_WRITES_PER_MINUTE = 30;

/**
 * What every back-office write passes before it reaches `SystemAdmin`: the admin's write rate. The
 * actor of the audit comes from the session, never the body.
 */
@Injectable()
export class SystemWriteGate {
  private readonly writes = new RateLimiter(SYSTEM_WRITES_PER_MINUTE);

  /** The audit actor (`web:<userId>`) once the write may go ahead; 429 otherwise. */
  admit(req: Request & HubRequestFields): string {
    const userId = req.session!.userId;
    if (!this.writes.take(userId)) throw new HubHttpError(429, 'RATE_LIMITED', 'Too many back-office writes; wait a minute');
    return `web:${userId}`;
  }
}
