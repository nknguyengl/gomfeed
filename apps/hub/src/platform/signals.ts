import { type ErrorCode, SignalInput, type SignalSeverity } from '@gomfeed/contracts';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from './db/with-tenant.ts';
import { createLogger, type Logger } from './logger.ts';

/** Read errors that pass by themselves (limits, timeouts, a stop, a closed browser, a busy hub). */
const PASSING_READ_ERRORS: ReadonlySet<ErrorCode> = new Set(['RATE_LIMITED', 'TIMEOUT', 'INTERRUPTED', 'BROWSER_OFFLINE', 'BUSY']);

/** Payloads above this are refused by `signals.emit` (NOTIFY carries at most 8000 bytes). */
const PAYLOAD_MAX_BYTES = 6000;

/**
 * `ok` for a scored lead; for a failed read `warn` when the error passes by itself, `bad`
 * otherwise; `bad` for an agent gone offline; an alert has its own level (`ok` once cleared).
 */
export function signalSeverity(input: SignalInput): SignalSeverity {
  switch (input.kind) {
    case 'lead':
      return 'ok';
    case 'read':
      if (input.ok) return 'info';
      return input.errorCode && PASSING_READ_ERRORS.has(input.errorCode) ? 'warn' : 'bad';
    case 'agent':
      return input.status === 'offline' ? 'bad' : 'info';
    case 'alert':
      return input.state === 'cleared' ? 'ok' : input.level;
    default:
      return 'info';
  }
}

let fallbackLogger: Logger | undefined;

/**
 * Writes one signal to the hub's signal log in `tx`, the transaction that did the work, so a
 * rolled-back job leaves nothing; the log NOTIFYs the back office at commit. A signal never
 * breaks its caller: one that fails the contract, or that the log refuses, is logged and dropped
 * (the write runs in a savepoint, so the caller's transaction goes on).
 */
export async function signal(tx: Tx, input: z.input<typeof SignalInput>, logger?: Logger): Promise<void> {
  const log = logger ?? (fallbackLogger ??= createLogger({ name: 'signals' }));
  const parsed = SignalInput.safeParse(input);
  if (!parsed.success) {
    log.warn({ kind: (input as { kind?: unknown }).kind, issues: parsed.error.issues.map((i) => i.message) }, 'signal dropped: not in the contract');
    return;
  }
  const { kind, ...fields } = parsed.data;
  const payload = JSON.stringify(fields);
  if (Buffer.byteLength(payload) > PAYLOAD_MAX_BYTES) {
    log.warn({ kind, bytes: Buffer.byteLength(payload) }, 'signal dropped: payload too large');
    return;
  }
  const named = fields as { workspaceId?: string; industryId?: string; channel?: string };
  try {
    await tx.transaction(async (savepoint) => {
      await savepoint.execute(sql`select signals.emit(
        ${kind}, ${signalSeverity(parsed.data)}, ${named.workspaceId ?? null}::uuid, ${named.industryId ?? null}::uuid,
        ${named.channel ?? null}, ${payload}::jsonb)`);
    });
  } catch (err) {
    log.warn({ kind, err }, 'signal dropped: the log refused it');
  }
}
