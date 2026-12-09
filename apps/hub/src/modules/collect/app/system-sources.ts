// The industry catalog the system reads, and the suggested sources a workspace adds while its
// industry has none. Decorator-free: the `hub` CLI runs it too.
import { CATALOG_SOURCE_KINDS, type Channel, type SourceParams } from '@gomfeed/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { recordAudit } from '../../../platform/audit.ts';
import type { Tx } from '../../../platform/db/with-tenant.ts';
import { canonicalParams, checkSourceSpec, isSystemOnly } from '../domain/source-rules.ts';
import { sources } from '../schema.ts';

/** One public read, as the industry catalog and the industry suggestion name it. */
export interface SystemSourceSpec {
  channel: Channel;
  action: string;
  params: SourceParams;
}

/** How often a catalog source (a pool feed) is read, and how much of it. */
export const SYSTEM_SOURCE_EVERY_MINUTES = 120;
export const SYSTEM_SOURCE_MAX_ITEMS = 20;

/**
 * A YouTube search spends one of the day's counted searches: read once a day, and keep all it
 * brings (up to ten videos' newest comments).
 */
export const YOUTUBE_SEARCH_EVERY_MINUTES = 24 * 60;
export const YOUTUBE_SEARCH_MAX_ITEMS = 100;

/**
 * A TikTok search also spends one of the day's counted searches, and one read takes the reader
 * 15–35 seconds: read once a day, and keep all it brings.
 */
export const TIKTOK_SEARCH_EVERY_MINUTES = 24 * 60;
export const TIKTOK_SEARCH_MAX_ITEMS = 100;

export interface ReadSchedule {
  everyMinutes: number;
  maxItems: number;
}

/** How often the system reads one of its sources (a pool feed), and how much of it; a suggested source starts with it too. */
export function systemReadSchedule(read: { channel: string; action: string }): ReadSchedule {
  if (read.action === 'search' && read.channel === 'youtube') return { everyMinutes: YOUTUBE_SEARCH_EVERY_MINUTES, maxItems: YOUTUBE_SEARCH_MAX_ITEMS };
  if (read.action === 'search' && read.channel === 'tiktok') return { everyMinutes: TIKTOK_SEARCH_EVERY_MINUTES, maxItems: TIKTOK_SEARCH_MAX_ITEMS };
  return { everyMinutes: SYSTEM_SOURCE_EVERY_MINUTES, maxItems: SYSTEM_SOURCE_MAX_ITEMS };
}

export type SystemSourceCheck = { ok: true; spec: SystemSourceSpec } | { ok: false; message: string };

/**
 * A source the catalog may list: one of the public kinds the hub reads without an account, with
 * params the source form would accept. Answers the params canonical, as they are stored.
 */
export function checkSystemSource(input: { channel: string; action: string; params: SourceParams }): SystemSourceCheck {
  const kind = `${input.channel}.${input.action}`;
  if (!(CATALOG_SOURCE_KINDS as readonly string[]).includes(kind)) {
    return { ok: false, message: `${kind} is not a source the catalog lists (known: ${CATALOG_SOURCE_KINDS.join(', ')})` };
  }
  const channel = input.channel as Channel;
  const checked = checkSourceSpec({ channel, action: input.action, backend: 'public', params: input.params });
  if (!checked.ok) return checked;
  return { ok: true, spec: { channel, action: input.action, params: canonicalParams(checked.params) } };
}

const readKey = (s: { channel: string; action: string; params: SourceParams }) => `${s.channel}|${s.action}|${JSON.stringify(canonicalParams(s.params))}`;

/** The enabled catalog sources of one industry, read from a tenant or pool transaction (the table itself is closed to workspaces). */
export async function industryCatalogSources(tx: Tx, industryId: string): Promise<SystemSourceSpec[]> {
  const result = await tx.execute<{ channel: Channel; action: string; params: SourceParams }>(sql`select channel, action, params from lookup.industry_sources(${industryId}::uuid)`);
  return result.rows;
}

/**
 * Labels the workspace's Facebook group sources that have no label with the group's name, where
 * discovery read one: a group's key is often a number nobody can tell apart. A label a member
 * wrote is never replaced. Answers how many were named. For a tenant transaction only: the names
 * come from a lookup the hub's own role alone may call.
 */
export async function nameGroupSources(tx: Tx, workspaceId: string): Promise<number> {
  const result = await tx.execute(sql`
    with unnamed as (
      select id, lower(params->>'group') as key from sources
      where workspace_id = ${workspaceId}::uuid and channel = 'facebook' and action = 'group' and label is null and params ? 'group'
    )
    update sources s set label = t.title
    from unnamed u join lookup.group_titles(array(select key from unnamed)) t on t.group_key = u.key
    where s.id = u.id`);
  return result.rowCount ?? 0;
}

/**
 * Called in the tenant transaction that saves the workspace's industry. While the industry's
 * catalog has no source the system reads, the reads the industry suggestion named become the
 * workspace's own sources, read on its own schedule; kinds only the system reads, and reads the
 * workspace has already, are skipped. With a catalog nothing is added: the subscription serves it.
 * Audited as `source.suggested_added`; answers how many were added.
 */
export async function addSuggestedSources(
  tx: Tx,
  input: { workspaceId: string; industryId: string; suggested: readonly SystemSourceSpec[]; userId: string },
): Promise<number> {
  const { workspaceId } = input;
  if ((await industryCatalogSources(tx, input.industryId)).length > 0) return 0;
  const wanted = new Map<string, SystemSourceSpec>();
  for (const raw of input.suggested) {
    if (isSystemOnly(raw.channel, raw.action)) continue;
    const checked = checkSystemSource(raw);
    if (checked.ok) wanted.set(readKey(checked.spec), checked.spec);
  }
  if (wanted.size === 0) return 0;
  const existing = await tx
    .select({ channel: sources.channel, action: sources.action, params: sources.params })
    .from(sources)
    .where(and(eq(sources.workspaceId, workspaceId), eq(sources.backend, 'public')));
  const have = new Set(existing.map(readKey));
  const missing = [...wanted].filter(([key]) => !have.has(key)).map(([, spec]) => spec);
  if (missing.length === 0) return 0;
  const added = await tx
    .insert(sources)
    .values(missing.map((spec) => ({ workspaceId, channel: spec.channel, action: spec.action, params: spec.params, backend: 'public', ...systemReadSchedule(spec) })))
    .onConflictDoNothing()
    .returning({ id: sources.id });
  if (added.length === 0) return 0;
  await nameGroupSources(tx, workspaceId);
  await recordAudit(tx, {
    workspaceId,
    actor: { type: 'user', id: input.userId },
    action: 'source.suggested_added',
    target: `industry:${input.industryId}`,
    metadata: { added: added.length },
  });
  return added.length;
}
