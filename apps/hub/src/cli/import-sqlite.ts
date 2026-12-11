// Import of the legacy SQLite collector into one workspace, and the comparison that proves it
// complete. Runs from the `hub` CLI as hub_app inside `withTenant`, so RLS confines every write to
// the target workspace; nothing reachable from here may import Nest.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  Backend,
  Channel,
  ReadLimits,
  SocialAccountId,
  SourceParams,
  Topic,
  isErrorCode,
} from '@gomfeed/contracts';
import { accountHealth, socialAccounts } from '../modules/accounts/system.ts';
import {
  canonicalParams,
  checkSourceSpec,
  itemSources,
  itemTopics,
  items,
  itemVersions,
  legacyIdMap,
  lockItemRevs,
  runs,
  runWarningsOf,
  sources,
  storableText,
  storableDeep,
} from '../modules/collect/system.ts';
import { writeLimits } from '../modules/outreach/system.ts';
import { recordAudit } from '../platform/audit.ts';
import type { TenantDb, Tx } from '../platform/db/with-tenant.ts';

/** A failure the operator can act on (missing workspace, wrong file, bad mapping): printed without a stack. */
export class OperatorError extends Error {}

/** The legacy schema version (meta.schema_version) this import understands. */
export const LEGACY_SCHEMA_VERSION = 2;

/** Legacy tables mapped one row to one hub row through `legacy_id_map`. */
type MappedTable = 'sources' | 'items' | 'item_versions' | 'runs' | 'item_topics' | 'accounts';

/** Key of a legacy `accounts` row (name, channel) in `legacy_id_map`. */
const accountKey = (a: { name: string; channel: string }) => `${a.channel}:${a.name}`;

// ---- Reading the legacy database -------------------------------------------------------------

/** Opens the legacy file read-only and refuses a schema this import does not know. */
export function openLegacy(file: string): DatabaseSync {
  if (!existsSync(file)) throw new OperatorError(`legacy database not found: ${file}`);
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(file, { readOnly: true });
  } catch (err) {
    throw new OperatorError(`cannot open ${file} read-only: ${(err as Error).message}`);
  }
  let version: number;
  try {
    const row = db.prepare("select value from meta where key = 'schema_version'").get() as { value?: unknown } | undefined;
    version = Number(row?.value);
  } catch {
    db.close();
    throw new OperatorError(`${file} is not a legacy collector database (no meta table)`);
  }
  if (version !== LEGACY_SCHEMA_VERSION) {
    db.close();
    throw new OperatorError(`${file} has legacy schema version ${version}; this import reads version ${LEGACY_SCHEMA_VERSION}`);
  }
  return db;
}

/**
 * Consistent copy of the legacy database next to it, before anything is imported: `VACUUM INTO`
 * includes pages still in the -wal file, and works on a read-only connection.
 */
export function backupLegacy(db: DatabaseSync, file: string, now = new Date()): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const target = path.join(path.dirname(file), `${path.basename(file, '.db')}.pre-import-${stamp}.db`);
  try {
    db.prepare('VACUUM INTO ?').run(target);
  } catch (err) {
    throw new OperatorError(`backup of ${file} failed, nothing imported: ${(err as Error).message}`);
  }
  return target;
}

/** The legacy collector named a source's backend after the tool that read it. */
const LEGACY_BACKENDS: Readonly<Record<string, string>> = { rsshub: 'public', opencli: 'account' };

const LegacySource = z.object({
  id: z.number().int(),
  channel: z.string(),
  action: z.string(),
  params: z.string(),
  backend: z.string(),
  account: z.string(),
  every_minutes: z.number().int(),
  max_items: z.number().int(),
  enabled: z.number().int(),
  label: z.string().nullable(),
  next_run_at: z.string().nullable(),
  fail_count: z.number().int(),
  empty_count: z.number().int(),
});
const LegacyItem = z.object({
  id: z.number().int(),
  channel: z.string(),
  native_id: z.string(),
  url: z.string(),
  author: z.string().nullable(),
  text: z.string(),
  posted_at: z.string().nullable(),
  first_seen_at: z.string(),
  last_seen_at: z.string(),
  raw: z.string(),
  rev: z.number().int(),
});
const LegacyItemSource = z.object({ item_id: z.number().int(), source_id: z.number().int(), first_seen_at: z.string() });
const LegacyItemVersion = z.object({ rowid: z.number().int(), item_id: z.number().int(), text: z.string(), seen_at: z.string() });
const LegacyRun = z.object({
  id: z.number().int(),
  source_id: z.number().int(),
  started_at: z.string(),
  finished_at: z.string().nullable(),
  fetched: z.number().int().nullable(),
  new: z.number().int().nullable(),
  updated: z.number().int().nullable(),
  error_code: z.string().nullable(),
  error_message: z.string().nullable(),
  warnings: z.string().nullable(),
});
const LegacyAccount = z.object({
  name: z.string(),
  channel: z.string(),
  lock_until: z.string().nullable(),
  strikes: z.number().int(),
  day: z.string().nullable(),
  runs_today: z.number().int(),
});
const LegacyTopics = z.object({
  item_id: z.number().int(),
  topics: z.string(),
  rev: z.number().int(),
  model: z.string(),
  classified_at: z.string(),
});

function rows<T extends z.ZodType>(db: DatabaseSync, schema: T, query: string): z.infer<T>[] {
  const parsed = z.array(schema).safeParse(db.prepare(query).all());
  if (!parsed.success) throw new OperatorError(`unexpected row shape in the legacy database (${query}): ${parsed.error.message}`);
  return parsed.data;
}

/** Everything the import and the comparison read from the legacy file, in insert order. */
export interface LegacySnapshot {
  sources: z.infer<typeof LegacySource>[];
  items: z.infer<typeof LegacyItem>[];
  itemSources: z.infer<typeof LegacyItemSource>[];
  itemVersions: z.infer<typeof LegacyItemVersion>[];
  runs: z.infer<typeof LegacyRun>[];
  accounts: z.infer<typeof LegacyAccount>[];
  itemTopics: z.infer<typeof LegacyTopics>[];
}

export function readLegacy(db: DatabaseSync): LegacySnapshot {
  return {
    sources: rows(db, LegacySource, 'select * from sources order by id'),
    // Ascending rev, so the hub's revs keep the legacy order of inserts and edits.
    items: rows(db, LegacyItem, 'select * from items order by rev'),
    itemSources: rows(db, LegacyItemSource, 'select item_id, source_id, first_seen_at from item_sources order by source_id, item_id'),
    itemVersions: rows(db, LegacyItemVersion, 'select rowid, item_id, text, seen_at from item_versions order by rowid'),
    runs: rows(db, LegacyRun, 'select * from runs order by id'),
    accounts: rows(db, LegacyAccount, 'select * from accounts order by name, channel'),
    itemTopics: rows(db, LegacyTopics, 'select * from item_topics order by item_id'),
  };
}

// ---- Operator input ----------------------------------------------------------------------------

/** `--account <legacyName>=<socialAccountId>`, repeatable: one legacy name may cover several platforms. */
export function parseAccountFlags(values: readonly string[]): Map<string, string[]> {
  const byName = new Map<string, string[]>();
  for (const value of values) {
    const at = value.lastIndexOf('=');
    const name = at > 0 ? value.slice(0, at).trim() : '';
    const id = at > 0 ? value.slice(at + 1).trim() : '';
    if (!name || !SocialAccountId.safeParse(id).success) {
      throw new OperatorError(`--account expects <legacyName>=<socialAccountId uuid>, got "${value}"`);
    }
    byName.set(name, [...(byName.get(name) ?? []), id]);
  }
  return byName;
}

const LegacyConfig = z.object({
  accounts: z
    .record(
      z.string(),
      z.object({
        dailyRuns: z.number().int().min(0),
        hours: z.tuple([z.number().int().min(0).max(24), z.number().int().min(0).max(24)]).optional(),
      }),
    )
    .default({}),
});
export type LegacyAccountsConfig = z.infer<typeof LegacyConfig>['accounts'];

/** The `accounts` part of the legacy config.json (daily runs and hours per legacy account name). */
export async function readLegacyConfig(file: string): Promise<LegacyAccountsConfig> {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    throw new OperatorError(`cannot read legacy config ${file}: ${(err as Error).message}`);
  }
  const parsed = LegacyConfig.safeParse(json);
  if (!parsed.success) throw new OperatorError(`unexpected legacy config ${file}: ${parsed.error.message}`);
  return parsed.data.accounts;
}

/**
 * Legacy `{dailyRuns, hours: [start, end)}` as hub read limits. The legacy end may be 24 (the hub
 * writes it 0, same window), `[0, 24]` is every hour, and the cap is bounded to the hub's 1..500.
 * An empty window (`start == end`) has no hub equivalent: null, with a warning, and the account's
 * hours stay as they are.
 */
export function readLimitsFromLegacy(config: LegacyAccountsConfig[string]): { limits: ReadLimits | null; warnings: string[] } {
  const warnings: string[] = [];
  const dailyRunCap = Math.min(Math.max(config.dailyRuns, 1), 500);
  if (config.dailyRuns === 0) warnings.push(`dailyRuns 0 (never read): its opencli sources are imported disabled, cap set to 1`);
  else if (dailyRunCap !== config.dailyRuns) warnings.push(`dailyRuns ${config.dailyRuns} bounded to ${dailyRunCap}`);
  let activeHours: [number, number] | null = null;
  if (config.hours) {
    const [start, end] = [config.hours[0] % 24, config.hours[1] % 24];
    if (config.hours[0] === 0 && config.hours[1] === 24) activeHours = null;
    else if (start === end) {
      warnings.push(`hours [${config.hours.join(', ')}] is an empty window; not imported`);
      return { limits: null, warnings };
    } else activeHours = [start, end];
  }
  return { limits: ReadLimits.parse({ dailyRunCap, activeHours }), warnings };
}

// ---- Import ------------------------------------------------------------------------------------

export interface ImportOptions {
  workspaceId: string;
  /** Legacy account name → hub social account ids (one per platform). */
  accounts: Map<string, string[]>;
  /** Legacy config accounts; when given, mapped accounts get their read limits. */
  config?: LegacyAccountsConfig;
  /** File name recorded in the audit trail. */
  file: string;
  actor: string;
}

export interface ImportResult {
  /** Rows written (inserted or updated) per legacy table. */
  written: Record<MappedTable | 'item_sources' | 'accounts', number>;
  /** Legacy accounts with opencli sources but no `--account` mapping for their platform. */
  unmappedAccounts: string[];
  warnings: string[];
}

const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max);

/** Legacy timestamps are ISO text; anything unparsable becomes null rather than a wrong date. */
function timestamp(value: string | null): Date | null {
  if (value === null) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}

function jsonOrNull(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The workspace exists and the hub does not collect for it yet. After cutover the hub's own
 * schedule (next run, fail count) is the truth; the frozen legacy values would overwrite it. The
 * row stays locked, so a cutover cannot complete in the middle of an import.
 */
async function assertWorkspace(tx: Tx, workspaceId: string): Promise<void> {
  const settings = await tx.execute<{ cutover_done: boolean }>(
    sql`select cutover_done from workspace_settings where workspace_id = ${workspaceId} for update`,
  );
  const row = settings.rows[0];
  if (!row) throw new OperatorError(`workspace not found: ${workspaceId}`);
  if (row.cutover_done) {
    throw new OperatorError(
      `workspace ${workspaceId} is already cut over: the hub's schedule is authoritative now. Run \`hub cutover --rollback\` first to import again`,
    );
  }
}

/** A legacy run's error code as a hub one: a code the hub does not know becomes INTERNAL. */
const legacyErrorCode = (code: string | null) => (code === null ? null : isErrorCode(code) ? code : 'INTERNAL');

/** legacy_id_map of the workspace, per table. */
async function loadMap(tx: Tx): Promise<Map<string, Map<string, string>>> {
  const all = await tx.select().from(legacyIdMap);
  const byTable = new Map<string, Map<string, string>>();
  for (const row of all) {
    if (!byTable.has(row.tableName)) byTable.set(row.tableName, new Map());
    byTable.get(row.tableName)!.set(row.legacyId, row.newId);
  }
  return byTable;
}

/**
 * Resolves `--account` ids to the workspace's social accounts (RLS hides other workspaces'), and
 * returns the hub account for a legacy (name, channel): the mapped id whose platform is the channel.
 */
async function resolveAccounts(tx: Tx, mapping: Map<string, string[]>) {
  const ids = [...mapping.values()].flat();
  const found = ids.length
    ? await tx.select({ id: socialAccounts.id, platform: socialAccounts.platform }).from(socialAccounts).where(inArray(socialAccounts.id, ids))
    : [];
  const platformOf = new Map(found.map((a) => [a.id, a.platform]));
  const byKey = new Map<string, string>();
  for (const [name, accountIds] of mapping) {
    for (const id of accountIds) {
      const platform = platformOf.get(id);
      if (!platform) throw new OperatorError(`--account ${name}=${id}: no such social account in this workspace`);
      const key = `${name}\u0000${platform}`;
      if (byKey.has(key) && byKey.get(key) !== id) throw new OperatorError(`--account ${name}: two accounts for ${platform}`);
      byKey.set(key, id);
    }
  }
  return {
    accountFor: (name: string, channel: string): string | null => byKey.get(`${name}\u0000${channel}`) ?? null,
    idsOf: (name: string): string[] => mapping.get(name) ?? [],
  };
}

/**
 * Imports the snapshot into the workspace in one transaction: all of it or nothing. Each legacy row
 * is looked up in `legacy_id_map` first; a mapped row that still exists is updated with the legacy
 * values that can change (schedule state, edited text, a finished run), so running the import again
 * before cutover brings the hub up to the frozen legacy state without duplicating anything. A row
 * that already exists in the hub by its natural key (same read, same post) is reused, not copied.
 */
export async function importLegacy(tenantDb: TenantDb, legacy: LegacySnapshot, options: ImportOptions): Promise<ImportResult> {
  return tenantDb.withTenant(options.workspaceId, async (tx) => {
    await assertWorkspace(tx, options.workspaceId);
    const map = await loadMap(tx);
    const mapped = (table: MappedTable, legacyId: number | string) => map.get(table)?.get(String(legacyId));
    const remember = async (table: MappedTable, legacyId: number | string, newId: string) => {
      if (mapped(table, legacyId) === newId) return;
      await tx
        .insert(legacyIdMap)
        .values({ workspaceId: options.workspaceId, tableName: table, legacyId: String(legacyId), newId })
        .onConflictDoUpdate({ target: [legacyIdMap.workspaceId, legacyIdMap.tableName, legacyIdMap.legacyId], set: { newId } });
      if (!map.has(table)) map.set(table, new Map());
      map.get(table)!.set(String(legacyId), newId);
    };
    const { accountFor, idsOf } = await resolveAccounts(tx, options.accounts);
    const result: ImportResult = {
      written: { sources: 0, items: 0, item_sources: 0, item_versions: 0, runs: 0, item_topics: 0, accounts: 0 },
      unmappedAccounts: [],
      warnings: [],
    };
    const unmapped = new Set<string>();

    // Sources. An account source without a mapped account for its platform comes in disabled with
    // no account (the schema allows that only for account sources); mapping it on a later run enables it.
    const sourceIds = new Map<number, string>();
    for (const s of legacy.sources) {
      const channel = Channel.safeParse(s.channel);
      const backend = Backend.safeParse(LEGACY_BACKENDS[s.backend]);
      const params = SourceParams.safeParse(jsonOrNull(s.params));
      if (!channel.success || !backend.success || !params.success) {
        result.warnings.push(`source #${s.id}: ${s.channel} ${s.action} ${s.backend} is not readable by the hub; skipped`);
        continue;
      }
      const account = backend.data === 'account' ? accountFor(s.account, channel.data) : null;
      if (backend.data === 'account' && !account) unmapped.add(`${s.account} (${channel.data})`);
      const spec = checkSourceSpec({ channel: channel.data, action: s.action, backend: backend.data, params: params.data });
      if (!spec.ok) result.warnings.push(`source #${s.id}: ${spec.message}; imported disabled`);
      const schedule = {
        everyMinutes: clamp(s.every_minutes, 5, 7 * 24 * 60),
        maxItems: clamp(s.max_items, 1, 100),
        label: s.label,
        nextRunAt: timestamp(s.next_run_at),
        failCount: s.fail_count,
        emptyCount: s.empty_count,
      };
      // Legacy `dailyRuns: 0` meant the account never reads; the hub's cap starts at 1, so the
      // source itself stays off instead.
      const neverRead = backend.data === 'account' && options.config?.[s.account]?.dailyRuns === 0;
      const enabled = s.enabled === 1 && spec.ok && !neverRead && (backend.data === 'public' || account !== null);
      const values = {
        workspaceId: options.workspaceId,
        channel: channel.data,
        action: s.action,
        params: canonicalParams(spec.ok ? spec.params : params.data),
        backend: backend.data,
        socialAccountId: account,
        enabled,
        ...schedule,
      };
      let id = mapped('sources', s.id);
      const [existing] = id ? await tx.select({ socialAccountId: sources.socialAccountId }).from(sources).where(eq(sources.id, id)) : [];
      if (existing && id) {
        // An account mapped only now completes a source imported before it was known.
        const adopt = existing.socialAccountId === null && account !== null ? { socialAccountId: account, enabled } : {};
        await tx.update(sources).set({ ...schedule, ...adopt }).where(eq(sources.id, id));
      } else {
        const [inserted] = await tx.insert(sources).values(values).onConflictDoNothing().returning({ id: sources.id });
        id =
          inserted?.id ??
          (
            await tx
              .select({ id: sources.id })
              .from(sources)
              .where(
                and(
                  eq(sources.channel, values.channel),
                  eq(sources.action, values.action),
                  eq(sources.backend, values.backend),
                  sql`${sources.params} = ${JSON.stringify(values.params)}::jsonb`,
                ),
              )
              // Locked like the rows written above, before the rev lock (see the items below).
              .for('no key update')
          )[0]?.id;
        if (!id) throw new Error(`source #${s.id} neither inserted nor found`);
        await remember('sources', s.id, id);
      }
      sourceIds.set(s.id, id);
      result.written.sources++;
    }
    result.unmappedAccounts = [...unmapped].sort();

    // Items, then their links, versions and topics. Revs come from the hub's sequence: any change
    // the item shows takes a new `rev`, and other text than the hub has a new `text_rev` too, as the
    // hub's own upsert does. The rev lock is taken only now, with every imported source row already
    // locked: a run finishing meanwhile locks its source before the rev lock too, so the two wait
    // for each other in the same order.
    await lockItemRevs(tx, options.workspaceId);
    // Every rev drawn from here on is above this one, every rev the workspace had is below it.
    const revFloor = Number(
      (await tx.execute<{ rev: string }>(sql`select nextval('items_rev_seq')::text as rev`)).rows[0]!.rev,
    );
    const itemIds = new Map<number, { id: string; rev: number; textRev: number; text: string }>();
    for (const it of legacy.items) {
      const channel = Channel.safeParse(it.channel);
      if (!channel.success) {
        result.warnings.push(`item #${it.id}: channel ${it.channel} unknown; skipped`);
        continue;
      }
      const text = storableText(it.text);
      const content = {
        url: storableText(it.url),
        author: it.author === null ? null : storableText(it.author),
        text,
        postedAt: timestamp(it.posted_at),
        raw: storableDeep(jsonOrNull(it.raw)),
      };
      const lastSeenAt = timestamp(it.last_seen_at) ?? new Date();
      const mappedId = mapped('items', it.id);
      let row: { id: string; rev: number; textRev: number; text: string } | undefined;
      if (mappedId) {
        const shown = sql`(${items.text}, ${items.url}, ${items.author}, ${items.postedAt}, ${items.raw})`;
        const imported = sql`(${text}::text, ${content.url}::text, ${content.author}::text, ${content.postedAt?.toISOString() ?? null}::timestamptz, ${content.raw === null ? null : JSON.stringify(content.raw)}::jsonb)`;
        [row] = await tx
          .update(items)
          .set({
            ...content,
            lastSeenAt: sql`greatest(${items.lastSeenAt}, ${lastSeenAt.toISOString()}::timestamptz)`,
            rev: sql`case when ${shown} is distinct from ${imported} then nextval('items_rev_seq') else ${items.rev} end`,
            textRev: sql`case when ${items.text} is distinct from ${text} then nextval('items_rev_seq') else ${items.textRev} end`,
          })
          // A post the hub has read again since then keeps the hub's newer text.
          .where(and(eq(items.id, mappedId), lte(items.lastSeenAt, lastSeenAt)))
          .returning({ id: items.id, rev: items.rev, textRev: items.textRev, text: items.text });
      }
      if (!row) {
        const firstSeenAt = timestamp(it.first_seen_at) ?? lastSeenAt;
        [row] = await tx
          .insert(items)
          .values({ workspaceId: options.workspaceId, channel: channel.data, nativeId: it.native_id, firstSeenAt, lastSeenAt, ...content })
          .onConflictDoNothing()
          .returning({ id: items.id, rev: items.rev, textRev: items.textRev, text: items.text });
        // The hub already read this post itself: keep its row, link the legacy history to it.
        row ??= (
          await tx
            .select({ id: items.id, rev: items.rev, textRev: items.textRev, text: items.text })
            .from(items)
            .where(and(eq(items.channel, channel.data), eq(items.nativeId, it.native_id)))
        )[0];
        if (!row) throw new Error(`item #${it.id} neither inserted nor found`);
        await remember('items', it.id, row.id);
      }
      itemIds.set(it.id, row);
      result.written.items++;
    }

    for (const link of legacy.itemSources) {
      const item = itemIds.get(link.item_id);
      const source = sourceIds.get(link.source_id);
      if (!item || !source) continue;
      const inserted = await tx
        .insert(itemSources)
        .values({ workspaceId: options.workspaceId, itemId: item.id, sourceId: source, firstSeenAt: timestamp(link.first_seen_at) ?? new Date() })
        .onConflictDoNothing()
        .returning({ itemId: itemSources.itemId });
      result.written.item_sources += inserted.length;
    }

    for (const v of legacy.itemVersions) {
      const item = itemIds.get(v.item_id);
      if (!item) continue;
      const id = mapped('item_versions', v.rowid);
      if (id && (await tx.select({ id: itemVersions.id }).from(itemVersions).where(eq(itemVersions.id, id))).length) continue;
      const [row] = await tx
        .insert(itemVersions)
        .values({ workspaceId: options.workspaceId, itemId: item.id, text: v.text, seenAt: timestamp(v.seen_at) ?? new Date() })
        .returning({ id: itemVersions.id });
      await remember('item_versions', v.rowid, row!.id);
      result.written.item_versions++;
    }

    // Topics keep their labels and model. Labels computed for the item's current legacy rev count as
    // current for its hub text rev only when the hub has that same text (it may have read a newer
    // one); otherwise they get rev 0 so the hub's classifier labels the item again. New labels on an
    // item that already had its rev before this import change it: new rev.
    const legacyText = new Map(legacy.items.map((it) => [it.id, { rev: it.rev, text: storableText(it.text) }]));
    for (const t of legacy.itemTopics) {
      const item = itemIds.get(t.item_id);
      if (!item) continue;
      const labels = z.array(z.string()).safeParse(jsonOrNull(t.topics));
      const topics = (labels.success ? labels.data : []).filter((label) => Topic.safeParse(label).success);
      const source = legacyText.get(t.item_id);
      const rev = source && t.rev >= source.rev && source.text === item.text ? item.textRev : 0;
      const classifiedAt = timestamp(t.classified_at) ?? new Date();
      const written = await tx
        .insert(itemTopics)
        .values({ itemId: item.id, workspaceId: options.workspaceId, topics, rev, model: t.model, classifiedAt })
        .onConflictDoUpdate({
          target: itemTopics.itemId,
          set: { topics, rev, model: t.model, classifiedAt },
          // Only labels of an older text are replaced: never the ones the hub computed for its current
          // text, and an import run again does not write the same labels twice.
          setWhere: sql`${itemTopics.rev} < ${rev}`,
        })
        .returning({ itemId: itemTopics.itemId });
      if (written.length > 0 && item.rev < revFloor) {
        await tx.update(items).set({ rev: sql`nextval('items_rev_seq')` }).where(eq(items.id, item.id));
      }
      await remember('item_topics', t.item_id, item.id);
      result.written.item_topics += written.length;
    }

    // Runs become history: no agent job, and a run the legacy daemon never finished is closed as
    // interrupted (the hub allows one open run per source, and only for a read in progress).
    for (const r of legacy.runs) {
      const source = sourceIds.get(r.source_id);
      if (!source) continue;
      const startedAt = timestamp(r.started_at) ?? new Date();
      const finishedAt = timestamp(r.finished_at);
      const warnings = z.array(z.string()).safeParse(jsonOrNull(r.warnings));
      const outcome = {
        finishedAt: finishedAt ?? startedAt,
        fetched: r.fetched ?? 0,
        new: r.new ?? 0,
        updated: r.updated ?? 0,
        errorCode: finishedAt ? legacyErrorCode(r.error_code) : (legacyErrorCode(r.error_code) ?? 'INTERRUPTED'),
        errorMessage: finishedAt ? r.error_message : (r.error_message ?? 'unfinished in the legacy collector'),
        warnings: warnings.success ? runWarningsOf(warnings.data) : [],
      };
      const id = mapped('runs', r.id);
      const updated = id ? await tx.update(runs).set(outcome).where(eq(runs.id, id)).returning({ id: runs.id }) : [];
      if (updated.length === 0) {
        const [row] = await tx
          .insert(runs)
          .values({ workspaceId: options.workspaceId, sourceId: source, startedAt, jobId: null, ...outcome })
          .returning({ id: runs.id });
        await remember('runs', r.id, row!.id);
      }
      result.written.runs++;
    }

    // Account state (lock, strikes, today's reads) of mapped accounts; the stricter value wins when
    // the hub already has state for the account. The legacy day is the user's local date.
    for (const a of legacy.accounts) {
      const account = accountFor(a.name, a.channel);
      if (!account) continue;
      const lockedUntil = timestamp(a.lock_until);
      const day = a.day && /^\d{4}-\d{2}-\d{2}$/.test(a.day) ? a.day : null;
      await tx
        .insert(accountHealth)
        .values({ socialAccountId: account, workspaceId: options.workspaceId, lockedUntil, strikes: a.strikes, runsToday: a.runs_today, runsDay: day })
        .onConflictDoUpdate({
          target: accountHealth.socialAccountId,
          set: {
            lockedUntil: sql`greatest(${accountHealth.lockedUntil}, excluded.locked_until)`,
            strikes: sql`greatest(${accountHealth.strikes}, excluded.strikes)`,
            runsToday: sql`case when ${accountHealth.runsDay} is null or excluded.runs_day > ${accountHealth.runsDay} then excluded.runs_today
                                when excluded.runs_day = ${accountHealth.runsDay} then greatest(${accountHealth.runsToday}, excluded.runs_today)
                                else ${accountHealth.runsToday} end`,
            runsDay: sql`greatest(${accountHealth.runsDay}, excluded.runs_day)`,
          },
        });
      await remember('accounts', accountKey(a), account);
      result.written.accounts++;
    }

    // The legacy collector has been posting with these accounts for a while: no ramp-up for them.
    for (const id of new Set([...options.accounts.values()].flat())) {
      await tx
        .insert(writeLimits)
        .values({ accountId: id, workspaceId: options.workspaceId, rampUp: false })
        .onConflictDoUpdate({ target: writeLimits.accountId, set: { rampUp: false, updatedAt: sql`now()` } });
    }

    const readLimits: Record<string, ReadLimits> = {};
    for (const [name, config] of Object.entries(options.config ?? {})) {
      const ids = idsOf(name);
      if (ids.length === 0) continue;
      const { limits, warnings } = readLimitsFromLegacy(config);
      result.warnings.push(...warnings.map((w) => `config accounts.${name}: ${w}`));
      if (!limits) continue;
      for (const id of ids) {
        await tx
          .update(socialAccounts)
          .set({ dailyRunCap: limits.dailyRunCap, activeHoursStart: limits.activeHours?.[0] ?? null, activeHoursEnd: limits.activeHours?.[1] ?? null })
          .where(eq(socialAccounts.id, id));
        readLimits[id] = limits;
      }
    }

    await recordAudit(tx, {
      workspaceId: options.workspaceId,
      actor: { type: 'system', id: options.actor },
      action: 'legacy.imported',
      target: path.basename(options.file),
      metadata: { written: result.written, unmappedAccounts: result.unmappedAccounts, readLimits, warnings: result.warnings.length },
    });
    return result;
  });
}

// ---- Comparison --------------------------------------------------------------------------------

export interface CountRow {
  name: string;
  legacy: number;
  /** Legacy rows found in the hub (a row the hub added on its own is not counted). */
  hub: number;
}

export interface Comparison {
  tables: CountRow[];
  /** Items per legacy source: legacy links vs the same links found in the hub. */
  sources: CountRow[];
  ok: boolean;
}

/**
 * Counts, per table and per source, how many legacy rows the workspace holds, through
 * `legacy_id_map`. Equal counts everywhere mean the import is complete; the hub may hold more
 * (its own reads), which does not count against it. Legacy accounts count once an import mapped them.
 */
export async function compareLegacy(tx: Tx, legacy: LegacySnapshot): Promise<Comparison> {
  const map = await loadMap(tx);
  const ids = async (table: MappedTable, query: Promise<{ id: string }[]>) => {
    const present = new Set((await query).map((r) => r.id));
    const m = map.get(table) ?? new Map<string, string>();
    return (legacyId: number) => {
      const id = m.get(String(legacyId));
      return id !== undefined && present.has(id) ? id : undefined;
    };
  };
  const source = await ids('sources', tx.select({ id: sources.id }).from(sources));
  const item = await ids('items', tx.select({ id: items.id }).from(items));
  const version = await ids('item_versions', tx.select({ id: itemVersions.id }).from(itemVersions));
  const run = await ids('runs', tx.select({ id: runs.id }).from(runs));
  const topic = await ids('item_topics', tx.select({ id: itemTopics.itemId }).from(itemTopics));
  const links = new Set((await tx.select().from(itemSources)).map((l) => `${l.sourceId}:${l.itemId}`));
  const linked = (l: { source_id: number; item_id: number }) => {
    const s = source(l.source_id);
    const i = item(l.item_id);
    return s !== undefined && i !== undefined && links.has(`${s}:${i}`);
  };

  const healthIds = new Set((await tx.select({ id: accountHealth.socialAccountId }).from(accountHealth)).map((r) => r.id));
  const accountMap = map.get('accounts') ?? new Map<string, string>();
  const mappedAccounts = legacy.accounts.filter((a) => accountMap.has(accountKey(a)));

  const count = <T>(list: readonly T[], found: (row: T) => unknown) => list.filter((row) => Boolean(found(row))).length;
  const tables: CountRow[] = [
    { name: 'sources', legacy: legacy.sources.length, hub: count(legacy.sources, (s) => source(s.id)) },
    { name: 'items', legacy: legacy.items.length, hub: count(legacy.items, (i) => item(i.id)) },
    { name: 'item_sources', legacy: legacy.itemSources.length, hub: count(legacy.itemSources, linked) },
    { name: 'item_versions', legacy: legacy.itemVersions.length, hub: count(legacy.itemVersions, (v) => version(v.rowid)) },
    { name: 'runs', legacy: legacy.runs.length, hub: count(legacy.runs, (r) => run(r.id)) },
    { name: 'item_topics', legacy: legacy.itemTopics.length, hub: count(legacy.itemTopics, (t) => topic(t.item_id)) },
    { name: 'accounts (mapped)', legacy: mappedAccounts.length, hub: count(mappedAccounts, (a) => healthIds.has(accountMap.get(accountKey(a))!)) },
  ];
  const perSource: CountRow[] = legacy.sources.map((s) => {
    const own = legacy.itemSources.filter((l) => l.source_id === s.id);
    return { name: `#${s.id} ${s.channel} ${s.action} ${s.params}${s.label ? ` (${s.label})` : ''}`, legacy: own.length, hub: count(own, linked) };
  });
  const ok = [...tables, ...perSource].every((row) => row.legacy === row.hub);
  return { tables, sources: perSource, ok };
}

/** Plain-text table of a comparison, one line per row, mismatches marked. */
export function formatComparison(comparison: Comparison): string[] {
  const line = (row: CountRow) =>
    `${row.legacy === row.hub ? '  ' : '!!'} ${row.name.padEnd(48)} ${String(row.legacy).padStart(7)} ${String(row.hub).padStart(7)}`;
  return [
    `   ${'table'.padEnd(48)} ${'legacy'.padStart(7)} ${'hub'.padStart(7)}`,
    ...comparison.tables.map(line),
    '',
    `   ${'items per source'.padEnd(48)} ${'legacy'.padStart(7)} ${'hub'.padStart(7)}`,
    ...comparison.sources.map(line),
    '',
    comparison.ok ? 'OK: every legacy row is in the hub' : 'MISMATCH: rows marked !! are missing in the hub',
  ];
}
