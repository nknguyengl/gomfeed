import type { NextFunction, Request, Response } from 'express';
import { errorBody } from './error-filter.ts';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF for a JSON API authenticated by a cookie session (SPA on the same origin): every unsafe
 * request that carries a Cookie header must come from a trusted Origin (the same list as
 * better-auth `trustedOrigins`), must not be `Sec-Fetch-Site: cross-site`, and must declare
 * `application/json` when it has a body (a cross-site form or no-cors fetch cannot send that
 * without a preflight, which the hub never grants). Requests without cookies (the agent API with
 * a bearer token) carry no ambient credential and pass. Runs before better-auth and Nest.
 */
export function csrfGuard(trustedOrigins: readonly string[]) {
  if (trustedOrigins.length === 0) throw new TypeError('csrfGuard needs at least one trusted origin');
  const allowed = new Set(trustedOrigins);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (SAFE.has(req.method) || !req.headers.cookie) return next();
    const origin = req.headers.origin;
    const site = req.headers['sec-fetch-site'];
    const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    const length = req.headers['content-length'];
    const bodyless = length === '0' || (length === undefined && req.headers['transfer-encoding'] === undefined);
    if (!origin || !allowed.has(origin) || site === 'cross-site' || (!bodyless && type !== 'application/json')) {
      res.status(403).json(errorBody('FORBIDDEN', 'Forbidden'));
      return;
    }
    next();
  };
}
