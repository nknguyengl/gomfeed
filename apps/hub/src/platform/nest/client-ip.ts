import type { IncomingHttpHeaders } from 'node:http';
import type { Request } from 'express';
import type { TrustProxy } from '../config.ts';

/**
 * The client address used for rate limits: Express' `req.ip`. Without `trust proxy` it is the
 * socket's peer address; behind a proxy every request would then share the proxy's address, so
 * `HUB_TRUST_PROXY` names the peers whose `X-Forwarded-For` is believed (see `applyTrustProxy`).
 */
export function clientIp(req: Pick<Request, 'ip' | 'socket'>): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

/**
 * Sets Express' `trust proxy` from `HUB_TRUST_PROXY`. Unset leaves Express' default (trust no
 * peer), so `X-Forwarded-For` from a direct client is ignored. With a list, the address is the
 * rightmost `X-Forwarded-For` entry not in it; with a hop count, the entry that many hops back.
 */
export function applyTrustProxy(app: { set(setting: string, value: unknown): unknown }, trust: TrustProxy | undefined): void {
  if (trust !== undefined) app.set('trust proxy', trust);
}

/**
 * Hands better-auth the same client address: its rate limiter and session records read only
 * `X-Forwarded-For` (one value, no knowledge of the socket peer or of `HUB_TRUST_PROXY`), so the
 * header is replaced by `clientIp`. Whatever a client sent is dropped; a direct client therefore
 * gets the bucket of its own address, and a forged header from an untrusted peer changes nothing.
 */
export function forwardClientIp(req: Pick<Request, 'ip' | 'socket'> & { headers: IncomingHttpHeaders }): void {
  req.headers['x-forwarded-for'] = clientIp(req);
}
