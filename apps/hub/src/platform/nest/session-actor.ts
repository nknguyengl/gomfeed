import type { NextFunction, Request, Response } from 'express';
import type { Logger } from '../logger.ts';
import { currentRequestContext } from './request-context.ts';
import type { SessionResolver } from './tokens.ts';

export const AUTH_PREFIX = '/api/auth/';

export const isAuthPath = (path: string): boolean => path === '/api/auth' || path.startsWith(AUTH_PREFIX);

/**
 * Before better-auth: for `/api/auth/*` requests with a cookie, resolve the session and put the
 * user id into the request context, so organization hooks (remove member, accept invitation, …)
 * audit the real actor. A failed lookup leaves the actor empty; the hooks then refuse to write.
 */
export function sessionActor(resolveSession: SessionResolver, logger: Logger) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!isAuthPath(req.path) || !req.headers.cookie) return next();
    resolveSession(req.headers).then(
      (session) => {
        const context = currentRequestContext();
        if (context && session) context.userId = session.userId;
        next();
      },
      (err: unknown) => {
        logger.warn({ err }, 'session lookup for the auth actor failed');
        next();
      },
    );
  };
}
