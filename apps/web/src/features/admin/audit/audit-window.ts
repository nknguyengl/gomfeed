import { localDay, SYSTEM_AUDIT_RANGE_DAYS } from '@gomfeed/contracts';

import { TIME_ZONE } from '@/i18n/config';
import type { HubPageQuery } from '@/lib/data-table-hub-query';

/** Days the trail shows across workspaces when no day is picked: today and the six before it. */
export const AUDIT_DEFAULT_DAYS = 7;

const DAY_MS = 86_400_000;

/**
 * The query with the window the hub needs across workspaces: without a workspace and without a
 * start day, the last `AUDIT_DEFAULT_DAYS` days up to `to` (or now). The start is a local midnight,
 * so the server and the browser build the same query all day long.
 */
export function withAuditWindow(query: HubPageQuery, now: number): HubPageQuery {
  if (query.workspaceId || query.from) return query;
  const end = typeof query.to === 'string' ? Date.parse(query.to) - 1 : now;
  const { start } = localDay(TIME_ZONE, new Date(end - (AUDIT_DEFAULT_DAYS - 1) * DAY_MS));
  return { ...query, from: start.toISOString() };
}

/** Whether a read across workspaces spans more days than the hub allows; it is then not sent. */
export function auditWindowTooLong(query: HubPageQuery, now: number): boolean {
  if (query.workspaceId || typeof query.from !== 'string') return false;
  const end = typeof query.to === 'string' ? Date.parse(query.to) : now;
  return end - Date.parse(query.from) > SYSTEM_AUDIT_RANGE_DAYS * DAY_MS;
}
