import { SIGNAL_OPS_TEXT_MAX } from '@gomfeed/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import type { Logger } from './logger.ts';
import { signal } from './signals.ts';

/** A short message to the hub's operator, sent in the background: it never throws nor rejects. */
export interface OpsNotifier {
  notify(text: string): void;
}

export interface OpsTelegramConfig {
  /** `HUB_TELEGRAM_API_ROOT` without a trailing slash. */
  apiRoot: string;
  token: string;
  chatId: string;
  /** Replaces the global fetch (tests). */
  fetch?: typeof fetch;
}

/** A slow Telegram must not keep a message in flight for long; a lost notice is acceptable. */
const SEND_TIMEOUT_MS = 5_000;

export const NO_OPS_NOTIFIER: OpsNotifier = { notify: () => {} };

/**
 * Sends each notice as a plain-text Telegram message to the operator's chat. A failure is logged
 * as a warning (status only: the request URL carries the token) and dropped.
 */
export function createOpsNotifier(config: OpsTelegramConfig | null, logger: Logger): OpsNotifier {
  if (!config) return NO_OPS_NOTIFIER;
  const url = `${config.apiRoot}/bot${config.token}/sendMessage`;
  const post = config.fetch ?? fetch;
  const send = async (text: string): Promise<void> => {
    try {
      const res = await post(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: config.chatId, text, link_preview_options: { is_disabled: true } }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (!res.ok) logger.warn({ status: res.status }, 'operator notice not sent');
      await res.body?.cancel();
    } catch (err) {
      logger.warn({ reason: err instanceof Error ? err.name : 'unknown' }, 'operator notice not sent');
    }
  };
  return {
    notify(text) {
      void send(text);
    },
  };
}

/**
 * Wraps `inner` so each notice is also written to the signal log as an `ops` signal (cut to
 * SIGNAL_OPS_TEXT_MAX), in a short transaction of its own on the app pool: the signal room shows
 * operator notices even when no Telegram is configured. Sending and recording do not depend on each
 * other; a failure of either is only logged.
 */
export function recordingOpsNotifier(inner: OpsNotifier, appPool: pg.Pool, logger: Logger): OpsNotifier {
  const db = drizzle({ client: appPool });
  const record = async (text: string): Promise<void> => {
    try {
      await db.transaction((tx) => signal(tx, { kind: 'ops', text: text.slice(0, SIGNAL_OPS_TEXT_MAX) }, logger));
    } catch (err) {
      logger.warn({ err }, 'operator notice not recorded');
    }
  };
  return {
    notify(text) {
      inner.notify(text);
      void record(text);
    },
  };
}
