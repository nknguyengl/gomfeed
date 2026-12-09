import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request context visible to code that receives no request object, e.g. better-auth hooks that
 * need the acting user for an audit row. Set by the session middleware for the whole request.
 */
export interface RequestContext {
  requestId: string;
  /** Signed-in user, when the request carries a valid session. */
  userId: string | null;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function currentRequestContext(): RequestContext | undefined {
  return storage.getStore();
}
