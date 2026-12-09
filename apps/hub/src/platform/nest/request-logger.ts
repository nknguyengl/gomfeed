import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Logger } from '../logger.ts';
import { runWithRequestContext } from './request-context.ts';

/**
 * First middleware: assigns a request id (echoed as `x-request-id`), opens the request-context
 * ALS for the rest of the request, and logs one line when the response finishes. Only method,
 * path, status and duration are logged: query strings, headers and bodies may carry tokens or
 * invitation ids.
 */
export function requestLogger(logger: Logger) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const requestId = randomUUID();
    const started = performance.now();
    res.setHeader('x-request-id', requestId);
    res.once('finish', () => {
      const ms = Math.round(performance.now() - started);
      logger.info({ requestId, method: req.method, path: req.path, status: res.statusCode, ms }, 'request');
    });
    runWithRequestContext({ requestId, userId: null }, next);
  };
}
