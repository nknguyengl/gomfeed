import { sql } from 'drizzle-orm';
import { fromDrizzle, PgBoss, type Job, type JobResult, type QueueOptions, type SendOptions } from 'pg-boss';
import { z } from 'zod';
import type { TenantDb, Tx } from './db/with-tenant.ts';
import type { Logger } from './logger.ts';
import { workspaceLive } from './db/workspace-live.ts';

/** pg-boss gets its own small pool so polling and maintenance cannot starve HTTP requests. */
export const JOBS_POOL_MAX = 5;

const DAY = 86_400;

/** Defaults for every work queue; a definition may override them. */
const DEFAULT_QUEUE: QueueOptions = {
  retryLimit: 3,
  retryDelay: 30,
  retryBackoff: true,
  retentionSeconds: 7 * DAY,
  deleteAfterSeconds: 3 * DAY,
};

/**
 * How a queue is polled and how many jobs one hub process runs at once. The defaults pull
 * batches of 10 and keep fetching while batches come back full, so a backlog drains far faster
 * than the 0.5 s poll alone allows; jobs of one batch run one after another, so a worker holds at
 * most one connection of the worker pool.
 */
export interface WorkerOptions {
  /** Idle poll, >= 0.5 s. */
  pollingIntervalSeconds: number;
  batchSize: number;
  /** Independent fetch loops for this queue in this process. */
  localConcurrency: number;
}

const DEFAULT_WORKER: WorkerOptions = { pollingIntervalSeconds: 0.5, batchSize: 10, localConcurrency: 2 };

/** Dead-letter queues are never worked; their jobs expire from the created state. */
const DEAD_LETTER_QUEUE: QueueOptions = { retentionSeconds: 30 * DAY, deleteAfterSeconds: 30 * DAY };

/**
 * Payload fields other than `workspaceId` must be uuids: pgboss tables have no RLS, so a job
 * carries only ids, and the handler re-reads the target under withTenant.
 */
type IdShape = Record<string, z.ZodUUID>;

type PayloadSchema<S extends IdShape> = z.ZodObject<{ workspaceId: z.ZodUUID } & S, z.core.$strict>;
export type JobPayload<S extends IdShape> = z.infer<PayloadSchema<S>>;

export interface JobDefinition<S extends IdShape, Target> {
  readonly name: string;
  readonly payload: PayloadSchema<S>;
  readonly queue: QueueOptions;
  readonly worker: WorkerOptions;
  /** Re-read the target row under the payload's workspace; null drops the job without writing. */
  load(tx: Tx, payload: JobPayload<S>): Promise<Target | null | undefined>;
  handle(tx: Tx, target: Target, payload: JobPayload<S>): Promise<void>;
}

export function defineJob<S extends IdShape, Target>(definition: {
  name: string;
  ids: S;
  queue?: QueueOptions;
  worker?: Partial<WorkerOptions>;
  load: (tx: Tx, payload: JobPayload<S>) => Promise<Target | null | undefined>;
  handle: (tx: Tx, target: Target, payload: JobPayload<S>) => Promise<void>;
}): JobDefinition<S, Target> {
  if (!NAME.test(definition.name)) throw new TypeError(`invalid job name: ${definition.name}`);
  const shape = { workspaceId: z.uuid(), ...definition.ids } as { workspaceId: z.ZodUUID } & S;
  return {
    name: definition.name,
    payload: z.strictObject(shape),
    queue: { ...DEFAULT_QUEUE, ...definition.queue },
    worker: { ...DEFAULT_WORKER, ...definition.worker },
    load: definition.load,
    handle: definition.handle,
  };
}

// `any` only erases the per-definition generics so definitions of different shapes fit in one
// list; payloads are still parsed by each definition's strict schema before use, and call sites
// go through the typed `defineJob` / `send` signatures.
export type AnyJobDefinition = JobDefinition<any, any>;

export type JobOutcome = 'done' | 'dropped';

/**
 * Runs a job's load and handle inside the transaction that `withTenant` opened for it. The hub
 * passes one that opens a `TenantTx` frame, so services that read `TenantTx.tx` work the same in
 * a job as in a request.
 */
export type JobWrap = <T>(workspaceId: string, tx: Tx, fn: () => Promise<T>) => Promise<T>;

const noWrap: JobWrap = (_workspaceId, _tx, fn) => fn();

/**
 * A recurring task (pg-boss cron, UTC): one run per tick across every hub process. `run` gets no
 * tenant: it lists what it needs and opens `withTenant` per workspace, which runs inside a
 * `TenantTx` frame on the worker pool like a job does.
 */
export interface ScheduleDefinition {
  readonly name: string;
  /** Five-field cron expression, e.g. `* * * * *` for every minute. */
  readonly cron: string;
  run(context: ScheduleContext): Promise<void>;
}

export interface ScheduleContext {
  withTenant<T>(workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
}

const NAME = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;
const CRON_FIELD = /^(\*|\d{1,2}(-\d{1,2})?(,\d{1,2}(-\d{1,2})?)*)(\/\d{1,2})?$/;

export function defineSchedule(definition: ScheduleDefinition): ScheduleDefinition {
  if (!NAME.test(definition.name)) throw new TypeError(`invalid schedule name: ${definition.name}`);
  const fields = definition.cron.trim().split(/\s+/);
  if (fields.length !== 5 || !fields.every((field) => CRON_FIELD.test(field))) {
    throw new TypeError(`invalid cron for ${definition.name}: ${definition.cron}`);
  }
  return { name: definition.name, cron: fields.join(' '), run: definition.run };
}

/** Schedules do not retry: the next tick is the retry. */
const SCHEDULE_QUEUE: QueueOptions = { retryLimit: 0, retentionSeconds: DAY, deleteAfterSeconds: DAY };

export interface JobsOptions {
  /** hub_app DSN (DATABASE_URL); pg-boss uses schema `pgboss`, owned by hub_app. */
  connectionString: string;
  /** Built on the worker pool (DB_WORKER_POOL_MAX), never on the HTTP pool. */
  tenantDb: TenantDb;
  logger: Logger;
  definitions: readonly AnyJobDefinition[];
  schedules?: readonly ScheduleDefinition[];
  wrap?: JobWrap;
}

export interface JobRegistration {
  jobs?: readonly AnyJobDefinition[];
  schedules?: readonly ScheduleDefinition[];
}

export interface Jobs {
  /**
   * Adds definitions before `start()`: modules whose handlers need their own services register
   * from `onModuleInit`. Throws after start or on a duplicate name.
   */
  register(registration: JobRegistration): void;
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Enqueue inside the caller's tenant transaction: the job exists only if the transaction commits. */
  send<S extends IdShape>(
    tx: Tx,
    definition: JobDefinition<S, unknown>,
    payload: JobPayload<S>,
    options?: Omit<SendOptions, 'db'>,
  ): Promise<string | null>;
  /** Delete every job (any queue, any state) of a workspace; call when the workspace is deleted. */
  purgeWorkspace(workspaceId: string): Promise<number>;
}

export function createJobs(options: JobsOptions): Jobs {
  const { tenantDb, logger, wrap = noWrap } = options;
  const definitions: AnyJobDefinition[] = [];
  const schedules: ScheduleDefinition[] = [];
  const names = new Set<string>();
  let started = false;

  function register(registration: JobRegistration): void {
    if (started) throw new Error('job definitions must be registered before jobs.start()');
    for (const item of [...(registration.jobs ?? []), ...(registration.schedules ?? [])]) {
      if (names.has(item.name)) throw new Error(`duplicate job or schedule name: ${item.name}`);
      names.add(item.name);
    }
    definitions.push(...(registration.jobs ?? []));
    schedules.push(...(registration.schedules ?? []));
  }
  register({ jobs: options.definitions, schedules: options.schedules });

  const scheduleContext: ScheduleContext = {
    withTenant: (workspaceId, fn) => tenantDb.withTenant(workspaceId, (tx) => wrap(workspaceId, tx, () => fn(tx))),
  };
  const boss = new PgBoss({
    connectionString: options.connectionString,
    schema: 'pgboss',
    max: JOBS_POOL_MAX,
    application_name: 'hub-jobs',
    // roles.sql creates the schema; CREATE SCHEMA IF NOT EXISTS would need CREATE on the database.
    createSchema: false,
  });
  boss.on('error', (err) => logger.error({ err }, 'pg-boss error'));

  async function run(definition: AnyJobDefinition, job: Job<unknown>): Promise<{ outcome: JobOutcome }> {
    // The strict schema guarantees `workspaceId: uuid` plus uuid id fields.
    const payload = definition.payload.parse(job.data) as { workspaceId: string } & Record<string, string>;
    const outcome = await tenantDb.withTenant(payload.workspaceId, (tx) =>
      wrap(payload.workspaceId, tx, async (): Promise<JobOutcome | 'workspace-deleted'> => {
        // A job queued before its workspace was deleted does nothing, and is not retried.
        if (!(await workspaceLive(tx, payload.workspaceId))) return 'workspace-deleted';
        const target = await definition.load(tx, payload);
        if (target == null) return 'dropped';
        await definition.handle(tx, target, payload);
        return 'done';
      }),
    );
    if (outcome === 'workspace-deleted') {
      logger.info({ job: definition.name, jobId: job.id }, 'job dropped: workspace deleted');
      return { outcome: 'dropped' };
    }
    if (outcome === 'dropped') {
      logger.warn({ job: definition.name, jobId: job.id }, 'job target not found in its workspace; dropped');
    }
    return { outcome };
  }

  return {
    register,

    async start() {
      started = true;
      await boss.start();
      for (const definition of definitions) {
        const deadLetter = `${definition.name}.dead`;
        await boss.createQueue(deadLetter, DEAD_LETTER_QUEUE);
        await boss.createQueue(definition.name, { ...definition.queue, deadLetter });
        const { batchSize, pollingIntervalSeconds, localConcurrency } = definition.worker;
        await boss.work(
          definition.name,
          {
            batchSize,
            pollingIntervalSeconds,
            localConcurrency,
            burstWhenBatchFull: batchSize > 1,
            perJobResults: true,
          },
          async (batch) => {
            const results: JobResult[] = [];
            for (const job of batch) {
              try {
                results.push({ id: job.id, status: 'completed', output: await run(definition, job) });
              } catch (err) {
                logger.error({ err, job: definition.name, jobId: job.id }, 'job failed');
                const message = err instanceof Error ? err.message : String(err);
                results.push({ id: job.id, status: 'failed', output: { message } });
              }
            }
            return results;
          },
        );
      }
      for (const schedule of schedules) {
        await boss.createQueue(schedule.name, SCHEDULE_QUEUE);
        await boss.schedule(schedule.name, schedule.cron, {}, { tz: 'UTC' });
        await boss.work(schedule.name, { batchSize: 1, localConcurrency: 1 }, async () => {
          try {
            await schedule.run(scheduleContext);
          } catch (err) {
            logger.error({ err, schedule: schedule.name }, 'schedule run failed');
            throw err;
          }
        });
      }
    },

    async stop() {
      await boss.stop({ graceful: true, timeout: 10_000 });
    },

    async send(tx, definition, payload, sendOptions = {}) {
      const data = definition.payload.parse(payload);
      return boss.send(definition.name, data, { ...sendOptions, db: fromDrizzle(tx, sql) });
    },

    async purgeWorkspace(workspaceId) {
      const id = z.uuid().parse(workspaceId);
      const { rows } = await boss
        .getDb()
        .executeSql(
          `with deleted as (delete from pgboss.job where data->>'workspaceId' = $1 returning 1)
           select count(*)::int as n from deleted`,
          [id],
        );
      return (rows[0] as { n: number } | undefined)?.n ?? 0;
    },
  };
}
