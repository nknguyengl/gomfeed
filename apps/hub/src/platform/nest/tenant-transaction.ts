import { Inject, Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { defer, lastValueFrom, type Observable } from 'rxjs';
import { tenantFrame } from '../db/tenant-frame.ts';
import type { TenantDb, Tx } from '../db/with-tenant.ts';
import type { Logger } from '../logger.ts';
import { AuditedDenial, recordDenial } from './audited-denial.ts';
import { TENANT_DB } from './db-tokens.ts';
import { LOGGER, type HubRequestFields } from './tokens.ts';

/** Nest stores this flag on `@Sse()` handlers; a stream must never hold a transaction open. */
const SSE_METADATA = '__sse__';

const NO_FRAME = 'no tenant transaction: the route needs @TenantScoped() (or the job runs outside createJobs)';

/**
 * Singleton accessor for the current tenant transaction. Services inject it and read `tx` on
 * every call; there is no request-scoped provider and no raw `db` to fall back to. Outside a
 * tenant frame it throws, so a forgotten decorator fails closed instead of reading 0 rows.
 */
@Injectable()
export class TenantTx {
  get tx(): Tx {
    const frame = tenantFrame.getStore();
    if (!frame) throw new Error(NO_FRAME);
    return frame.tx;
  }

  get workspaceId(): string {
    const frame = tenantFrame.getStore();
    if (!frame) throw new Error(NO_FRAME);
    return frame.workspaceId;
  }

  /**
   * Starts `fn` once the request transaction has committed, never when it rolls back: for side
   * effects outside the database (a message to the operator). `fn` must not throw or reject; it
   * gets no transaction. Outside a request transaction it throws.
   */
  afterCommit(fn: () => void): void {
    const frame = tenantFrame.getStore();
    if (!frame?.afterCommit) throw new Error('afterCommit needs a request transaction (@TenantScoped() route)');
    frame.afterCommit.push(fn);
  }

  /** For code outside HTTP (pg-boss handlers) that already holds a tenant transaction. */
  run<T>(workspaceId: string, tx: Tx, fn: () => Promise<T>): Promise<T> {
    return tenantFrame.run({ workspaceId, tx }, fn);
  }
}

/**
 * Runs the handler inside `withTenant` (transaction + `set_config('app.workspace_id')`). The
 * handler's result is awaited inside the transaction: a throw rolls back, a return commits before
 * Nest writes the response. The tx is handed out through a revocable proxy, so a reference kept
 * after the request throws instead of reaching a pooled client another request may be using.
 * Query builders created before the revoke are not covered; `no-floating-promises` guards those.
 * An `AuditedDenial` is audited after the rollback, in a transaction of its own.
 */
@Injectable()
export class TenantTransactionInterceptor implements NestInterceptor {
  constructor(
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (Reflect.getMetadata(SSE_METADATA, context.getHandler())) {
      throw new Error('@TenantTransaction() cannot wrap an @Sse() route; use @TenantOnly() and short withTenant calls');
    }
    const tenant = context.switchToHttp().getRequest<Request & HubRequestFields>().tenant;
    if (!tenant) throw new Error('TenantTransactionInterceptor ran without a scope guard setting req.tenant');
    return defer(() => {
      const afterCommit: (() => void)[] = [];
      return this.tenantDb
        .withTenant(tenant.workspaceId, (tx) => {
          const { proxy, revoke } = Proxy.revocable(tx, {});
          return tenantFrame
            .run({ workspaceId: tenant.workspaceId, tx: proxy, afterCommit }, () =>
              lastValueFrom(next.handle(), { defaultValue: undefined }),
            )
            .finally(revoke);
        })
        .then((result) => {
          for (const fn of afterCommit) {
            try {
              fn();
            } catch (err) {
              this.logger.warn({ err }, 'after-commit work failed');
            }
          }
          return result;
        })
        .catch(async (err: unknown) => {
          if (err instanceof AuditedDenial) await recordDenial(this.tenantDb, this.logger, tenant.workspaceId, err.audit);
          throw err;
        });
    });
  }
}
