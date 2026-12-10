#!/usr/bin/env node
import { IndustryProfileUpdate, IndustryStatus, type LlmTask } from '@gomfeed/contracts';
import type pg from 'pg';
import { parseArgs } from 'node:util';
import { backfills as registeredBackfills } from './backfills.ts';
import { checkCutover, completeCutover, rollbackCutover } from './cli/cutover.ts';
import { EvalFileError, evalLeads, formatEvalReport, readIndustryProfile, readLabelledPosts, readNotLeads } from './cli/eval-leads.ts';
import {
  backupLegacy,
  compareLegacy,
  formatComparison,
  importLegacy,
  openLegacy,
  OperatorError,
  parseAccountFlags,
  readLegacy,
  readLegacyConfig,
  type LegacySnapshot,
} from './cli/import-sqlite.ts';
import { runLlmCheck } from './cli/llm-check.ts';
import {
  createResetTokenIssuer,
  createSystemAdmin,
  GroupDiscoveryError,
  IndustryChangeError,
  IndustryNotPendingError,
  IndustrySourceError,
  UserNotFoundError,
  WorkspaceNotFoundError,
  WorkspaceNotRestorableError,
} from './modules/identity/system.ts';
import { CURRENT_PROMPTS, draftIndustry, IndustryDraftFile, isPromptVersion, needsIndustry, rewriteKeywords } from './modules/leads/system.ts';
import { createHubModels, findProvider, providerModel, type RoutedModel } from './modules/llm/system.ts';
import {
  ConfigError,
  loadBackupConfig,
  loadCheckSecretsConfig,
  loadEvalCliConfig,
  loadHubLlmCliConfig,
  loadMigrateConfig,
  loadOrExit,
  loadPrestartConfig,
  loadResetLinkConfig,
  loadRuntimeConfig,
  loadSystemConfig,
  loadTenantCliConfig,
  type Env,
  type HubLlmConfig,
} from './platform/config.ts';
import { DEFAULT_KEEP_DAYS, runBackup } from './platform/db/backup.ts';
import { runBackfillOnPool, type Backfill } from './platform/db/migrate-data.ts';
import { runMigrations } from './platform/db/migrate.ts';
import { runPrestart } from './platform/db/prestart.ts';
import { assertConnectionRole, createPool } from './platform/db/pool.ts';
import { createTenantDb, type TenantDb } from './platform/db/with-tenant.ts';
import { createOllamaClient } from './platform/llm/providers/index.ts';
import { createUrlGuard } from './platform/llm/ssrf-guard.ts';
import { createLogger, type Logger } from './platform/logger.ts';
import { createSecrets } from './platform/secrets.ts';

/**
 * Operator CLI. Each command loads only the environment it needs: `migrate` gets the hub_owner
 * DSN, which the long-running hub process refuses to accept; `system ...` gets only the
 * hub_system DSN. Output never includes connection strings or other secret values.
 */

export interface CliContext {
  env: Env;
  backfills: readonly Backfill[];
  logger: Logger;
  stdout(line: string): void;
  stderr(line: string): void;
}

interface Command {
  summary: string;
  run(argv: string[], cli: CliContext): Promise<number>;
}

/** Thrown for operator mistakes (bad flags, unknown names): printed without a stack trace. */
class UsageError extends Error {}

function parseLimit(flag: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d{1,9}$/.test(value)) throw new UsageError(`--${flag} must be a non-negative integer`);
  return Number(value);
}

/** Default operator identity: the OS user, so the audit trail says who ran the command. */
function defaultActor(env: Env): string {
  return `cli:${env.USER || env.USERNAME || 'unknown'}`;
}

async function withSystemPool<T>(cli: CliContext, fn: (pool: pg.Pool) => Promise<T>): Promise<T> {
  const config = loadOrExit(loadSystemConfig, cli.env);
  const pool = createPool({ connectionString: config.SYSTEM_DATABASE_URL, max: 1, applicationName: 'hub-cli' }, cli.logger);
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

/** hub_app pool for the commands that work in one workspace under RLS; refuses a role that bypasses it. */
async function withTenantDb<T>(cli: CliContext, fn: (tenantDb: TenantDb) => Promise<T>): Promise<T> {
  const config = loadOrExit(loadTenantCliConfig, cli.env);
  const pool = createPool({ connectionString: config.DATABASE_URL, max: 1, applicationName: 'hub-cli' }, cli.logger);
  try {
    await assertConnectionRole(pool, { bypassRls: false });
    return await fn(createTenantDb(pool));
  } finally {
    await pool.end();
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function workspaceArg(value: string | undefined): string {
  if (!value || !UUID.test(value)) throw new UsageError('--workspace <id> must be the workspace uuid');
  return value;
}

/** Reads the whole legacy file read-only and closes it; `backup` first copies it next to itself. */
function readLegacyFile(cli: CliContext, file: string | undefined, options: { backup: boolean }): LegacySnapshot {
  if (!file) throw new UsageError('--db <file> is required');
  const db = openLegacy(file);
  try {
    if (options.backup) cli.stdout(`backup: ${backupLegacy(db, file)}`);
    return readLegacy(db);
  } finally {
    db.close();
  }
}

const commands: Record<string, Command> = {
  'config check': {
    summary: 'Check the hub environment as the hub reads it at start, without connecting to anything; prints names, never values',
    async run(argv, cli) {
      parseArgs({ args: argv, options: {}, strict: true, allowPositionals: false });
      try {
        loadRuntimeConfig(cli.env);
      } catch (err) {
        if (!(err instanceof ConfigError)) throw err;
        cli.stdout(JSON.stringify({ ok: false, issues: err.issues }));
        return 1;
      }
      cli.stdout(JSON.stringify({ ok: true }));
      return 0;
    },
  },
  'llm check': {
    summary:
      'Send a one-word prompt to the hub model (HUB_LLM_*) to check its key and address; prints {"ok":true} or {"ok":false,"code":C} (AUTH, BLOCKED, TIMEOUT, UNREACHABLE, CONFIG, FAILED), never the key or the reply',
    async run(argv, cli) {
      parseArgs({ args: argv, options: {}, strict: true, allowPositionals: false });
      const result = await runLlmCheck(cli.env);
      cli.stdout(JSON.stringify(result));
      return result.ok ? 0 : 1;
    },
  },
  migrate: {
    summary: 'Back up the database, then apply pending migrations and custom SQL (as hub_owner)',
    async run(argv, cli) {
      parseArgs({ args: argv, options: {}, strict: true, allowPositionals: false });
      const config = loadOrExit(loadMigrateConfig, cli.env);
      const result = await runMigrations({
        connectionString: config.MIGRATION_DATABASE_URL,
        backupDir: config.HUB_BACKUP_DIR,
        logger: cli.logger,
      });
      cli.logger.info(result, result.backupFile ? 'migration complete' : 'nothing to migrate');
      return 0;
    },
  },
  prestart: {
    summary: 'Create the database and roles, set the login passwords (as a superuser), then back up and migrate (as hub_owner); safe to re-run',
    async run(argv, cli) {
      parseArgs({ args: argv, options: {}, strict: true, allowPositionals: false });
      const config = loadOrExit(loadPrestartConfig, cli.env);
      const result = await runPrestart({
        adminUrl: config.HUB_ADMIN_DATABASE_URL,
        ownerUrl: config.MIGRATION_DATABASE_URL,
        passwords: { hub_owner: config.HUB_OWNER_PASSWORD, hub_app: config.HUB_APP_PASSWORD, hub_system: config.HUB_SYSTEM_PASSWORD },
        backupDir: config.HUB_BACKUP_DIR,
        logger: cli.logger,
      });
      cli.logger.info(result, result.backupFile ? 'migration complete' : 'nothing to migrate');
      return 0;
    },
  },
  backup: {
    summary: `Dump the database into HUB_BACKUP_DIR, then delete dumps older than --keep-days (default ${DEFAULT_KEEP_DAYS}), or none with --no-prune (as hub_owner)`,
    async run(argv, cli) {
      const { values } = parseArgs({
        args: argv,
        options: { 'keep-days': { type: 'string' }, 'no-prune': { type: 'boolean' } },
        strict: true,
        allowPositionals: false,
      });
      const prune = values['no-prune'] !== true;
      if (!prune && values['keep-days'] !== undefined) throw new UsageError('--keep-days and --no-prune cannot be used together');
      const keepDays = parseLimit('keep-days', values['keep-days']) ?? DEFAULT_KEEP_DAYS;
      if (keepDays < 1) throw new UsageError('--keep-days must be at least 1');
      const config = loadOrExit(loadBackupConfig, cli.env);
      const result = await runBackup({
        connectionString: config.MIGRATION_DATABASE_URL,
        backupDir: config.HUB_BACKUP_DIR,
        keepDays,
        prune,
        logger: cli.logger,
      });
      cli.logger.info({ file: result.file, pruned: result.pruned.length }, 'backup complete');
      return 0;
    },
  },
  'system check-secrets': {
    summary: 'Decrypt every stored secret with the KEK, e.g. after a restore (hub_system, audited); prints counts, never values',
    async run(argv, cli) {
      const { values } = parseArgs({ args: argv, options: { actor: { type: 'string' } }, strict: true, allowPositionals: false });
      const config = loadOrExit(loadCheckSecretsConfig, cli.env);
      const pool = createPool({ connectionString: config.SYSTEM_DATABASE_URL, max: 1, applicationName: 'hub-cli' }, cli.logger);
      try {
        const check = await createSystemAdmin(pool).checkSecrets(createSecrets(config.HUB_KEK), values.actor?.trim() || defaultActor(cli.env));
        for (const failure of check.failures) cli.stdout(`failed: workspace ${failure.workspaceId}: ${failure.error}`);
        cli.stdout(`secrets: ${check.readable} readable, ${check.failures.length} failed`);
        if (check.readable + check.failures.length === 0) cli.stdout('no secrets stored: the KEK could not be checked against any data');
        return check.failures.length === 0 ? 0 : 1;
      } finally {
        await pool.end();
      }
    },
  },
  'system deleted-workspaces': {
    summary: 'List workspaces deleted by their owner and not purged yet, with the date each is purged (hub_system)',
    async run(argv, cli) {
      parseArgs({ args: argv, strict: true, allowPositionals: false, options: {} });
      const rows = await withSystemPool(cli, (pool) => createSystemAdmin(pool).listDeletedWorkspaces());
      for (const row of rows) cli.stdout(JSON.stringify(row));
      if (rows.length === 0) cli.stdout('no deleted workspaces');
      return 0;
    },
  },
  'system restore-workspace': {
    summary: 'Lift the deletion of a workspace still in its retention period (hub_system, audited): <id|slug> --reason R',
    async run(argv, cli) {
      const { values, positionals } = parseArgs({
        args: argv,
        allowPositionals: true,
        strict: true,
        options: { reason: { type: 'string' }, actor: { type: 'string' } },
      });
      const [workspace, ...extra] = positionals;
      if (!workspace || extra.length > 0) throw new UsageError('expected exactly one workspace id or slug');
      const reason = values.reason?.trim();
      if (!reason) throw new UsageError('--reason is required');
      const result = await withSystemPool(cli, (pool) =>
        createSystemAdmin(pool).restoreWorkspace({ workspace, reason, actor: values.actor?.trim() || defaultActor(cli.env) }),
      );
      cli.stdout(JSON.stringify(result));
      return 0;
    },
  },
  'system industries list': {
    summary: 'List the industry catalog, newest first (hub_system): [--status pending|approved|rejected|retired]',
    async run(argv, cli) {
      const { values } = parseArgs({ args: argv, strict: true, allowPositionals: false, options: { status: { type: 'string' } } });
      const status = values.status === undefined ? undefined : IndustryStatus.safeParse(values.status);
      if (status && !status.success) throw new UsageError(`unknown status "${values.status}": expected pending, approved, rejected or retired`);
      const rows = await withSystemPool(cli, (pool) => createSystemAdmin(pool).listIndustries(status?.data));
      for (const row of rows) cli.stdout(JSON.stringify(row));
      if (rows.length === 0) cli.stdout('no industries');
      return 0;
    },
  },
  'system industries show': {
    summary: 'Print one industry with its whole profile (hub_system): <id>',
    async run(argv, cli) {
      const { positionals } = parseArgs({ args: argv, strict: true, allowPositionals: true, options: {} });
      const [id, ...extra] = positionals;
      if (!id || extra.length > 0) throw new UsageError('expected exactly one industry id');
      const row = await withSystemPool(cli, (pool) => createSystemAdmin(pool).showIndustry(id));
      cli.stdout(JSON.stringify(row, null, 2));
      return 0;
    },
  },
  'system industries approve': {
    summary: 'Approve an industry left pending from before new ones were approved at once (hub_system, audited): <id> --reason R',
    run: (argv, cli) => reviewIndustry(argv, cli, 'approved'),
  },
  'system industries reject': {
    summary: 'Reject an industry left pending; only its proposer keeps it (hub_system, audited): <id> --reason R',
    run: (argv, cli) => reviewIndustry(argv, cli, 'rejected'),
  },
  'system industries update': {
    summary: 'Replace the profile of an approved or retired industry with an IndustryProfile JSON file (hub_system, audited): <id> --file F --reason R',
    async run(argv, cli) {
      const { values, positionals } = parseArgs({
        args: argv,
        allowPositionals: true,
        strict: true,
        options: { file: { type: 'string' }, reason: { type: 'string' }, actor: { type: 'string' } },
      });
      const [id, ...extra] = positionals;
      if (!id || extra.length > 0) throw new UsageError('expected exactly one industry id');
      if (!values.file) throw new UsageError('--file is required');
      const reason = requireReasonFlag(values.reason);
      const profile = await readIndustryProfile(values.file, IndustryProfileUpdate);
      const row = await withSystemPool(cli, (pool) => createSystemAdmin(pool).updateIndustry({ id, profile, reason, actor: values.actor?.trim() || defaultActor(cli.env) }));
      cli.stdout(JSON.stringify(row));
      return 0;
    },
  },
  'system industries rewrite-keywords': {
    summary:
      'Rewrite the default keywords and exclude keywords of the approved industries with the hub model (HUB_LLM_*), printing the old and new lists; nothing is written without --apply (hub_system, audited): [--id ID]... [--apply --reason R [--workspaces]]',
    async run(argv, cli) {
      const { values } = parseArgs({
        args: argv,
        allowPositionals: false,
        strict: true,
        options: {
          id: { type: 'string', multiple: true },
          apply: { type: 'boolean', default: false },
          workspaces: { type: 'boolean', default: false },
          reason: { type: 'string' },
          actor: { type: 'string' },
        },
      });
      const ids = (values.id ?? []).map((id) => id.trim());
      if (ids.includes('')) throw new UsageError('--id needs an industry id');
      if (values.workspaces && !values.apply) throw new UsageError('--workspaces goes with --apply');
      if (!values.apply && values.reason !== undefined) throw new UsageError('--reason goes with --apply');
      const reason = values.apply ? requireReasonFlag(values.reason) : null;
      const actor = values.actor?.trim() || defaultActor(cli.env);
      const routed = hubModel(cli, 'suggest_industry', 'rewrite-keywords');
      if (!routed) return 1;
      return withSystemPool(cli, async (pool) => {
        const admin = createSystemAdmin(pool);
        const targets = ids.length > 0 ? ids : (await admin.listIndustries('approved')).map((row) => row.id);
        const counts = { changed: 0, unchanged: 0, failed: 0 };
        // One industry at a time, each written in its own transaction: one that fails leaves the others.
        for (const id of targets) {
          try {
            const industry = await admin.showIndustry(id);
            // Checked before the model is paid for: only an approved or retired industry is rewritten.
            if (industry.status !== 'approved' && industry.status !== 'retired') throw new Error(`industry ${id} is ${industry.status}: only an approved or retired one is rewritten`);
            const result = await rewriteKeywords(routed, industry);
            if (!result.ok) throw new Error(`the model gave no usable lists (${result.code}): ${result.message}`);
            const after = result.value;
            const same =
              JSON.stringify(after.defaultKeywords) === JSON.stringify(industry.defaultKeywords) &&
              JSON.stringify(after.defaultExcludeKeywords) === JSON.stringify(industry.defaultExcludeKeywords);
            const line: Record<string, unknown> = {
              id,
              nameVi: industry.nameVi,
              keywords: { before: industry.defaultKeywords, after: after.defaultKeywords },
              excludeKeywords: { before: industry.defaultExcludeKeywords, after: after.defaultExcludeKeywords },
              tokens: { input: result.record.inputTokens, output: result.record.outputTokens },
            };
            if (reason !== null && (!same || values.workspaces)) {
              const done = await admin.rewriteIndustryKeywords({
                id,
                keywords: after.defaultKeywords,
                excludeKeywords: after.defaultExcludeKeywords,
                workspaces: values.workspaces,
                reason,
                actor,
              });
              Object.assign(line, { applied: true, workspaces: done.workspaces });
            }
            cli.stdout(JSON.stringify(line));
            if (same) counts.unchanged++;
            else counts.changed++;
          } catch (err) {
            counts.failed++;
            cli.stdout(JSON.stringify({ id, error: err instanceof Error ? err.message : String(err) }));
          }
        }
        cli.stdout(`${reason === null ? 'would change' : 'changed'} ${counts.changed}, unchanged ${counts.unchanged}, failed ${counts.failed}`);
        return counts.failed > 0 ? 1 : 0;
      });
    },
  },
  'system industries priority': {
    summary: 'Keep an approved industry warm before any workspace picks it, or stop (hub_system, audited): <id> --on|--off --reason R',
    async run(argv, cli) {
      const { values, positionals } = parseArgs({
        args: argv,
        allowPositionals: true,
        strict: true,
        options: { on: { type: 'boolean', default: false }, off: { type: 'boolean', default: false }, reason: { type: 'string' }, actor: { type: 'string' } },
      });
      const [id, ...extra] = positionals;
      if (!id || extra.length > 0) throw new UsageError('expected exactly one industry id');
      if (values.on === values.off) throw new UsageError('expected exactly one of --on and --off');
      const reason = requireReasonFlag(values.reason);
      const result = await withSystemPool(cli, (pool) =>
        createSystemAdmin(pool).setIndustryPriority({ id, priority: values.on, reason, actor: values.actor?.trim() || defaultActor(cli.env) }),
      );
      cli.stdout(JSON.stringify(result));
      return 0;
    },
  },
  'system industries create': {
    summary:
      'Draft a new industry from a description with the hub model (HUB_LLM_*) and print it with its catalog sources, writing nothing: --description D; then write that printed draft, saved to a file and reviewed (hub_system, audited): --from F --apply --reason R [--priority]',
    async run(argv, cli) {
      const { values } = parseArgs({
        args: argv,
        allowPositionals: false,
        strict: true,
        options: {
          description: { type: 'string' },
          from: { type: 'string' },
          priority: { type: 'boolean', default: false },
          apply: { type: 'boolean', default: false },
          reason: { type: 'string' },
          actor: { type: 'string' },
        },
      });
      if ((values.description === undefined) === (values.from === undefined)) throw new UsageError('expected exactly one of --description (draft) and --from (write)');
      if (values.description !== undefined) {
        // Drafting writes nothing: what is written is the draft the operator read, never a new one.
        if (values.apply || values.priority || values.reason !== undefined) {
          throw new UsageError('--description only drafts: save what it prints, review it, then run --from <file> --apply --reason R [--priority]');
        }
        const description = values.description.trim();
        if (description.length < 10) throw new UsageError('--description needs a sentence or two on what the industry sells and to whom');
        const routed = hubModel(cli, 'suggest_industry', 'create');
        if (!routed) return 1;
        return withSystemPool(cli, async (pool) => {
          const admin = createSystemAdmin(pool);
          const approved = await admin.listIndustries('approved');
          const catalog = await Promise.all(approved.map(async (row) => ({ ...row, leadDefinition: (await admin.showIndustry(row.id)).leadDefinition })));
          const result = await draftIndustry(routed, description, catalog);
          if (!result.ok) {
            cli.stderr(`the model gave no usable draft (${result.code}): ${result.message}`);
            return 1;
          }
          const { draft } = result;
          if (draft.kind === 'match') {
            cli.stdout(JSON.stringify({ match: { id: draft.match.id, nameVi: draft.match.nameVi }, reason: draft.reason, tokens: result.tokens }));
            cli.stderr('the catalog already has this industry: nothing to create (make it priority instead)');
            return 1;
          }
          // A group the model names from memory is unchecked: groups come from discovery, which measures them.
          const sources = draft.sources.filter((source) => source.channel !== 'facebook');
          cli.stdout(JSON.stringify({ profile: draft.profile, sources, reason: draft.reason, tokens: result.tokens }, null, 2));
          return 0;
        });
      }
      if (!values.apply) throw new UsageError('--from writes the draft only with --apply --reason R');
      const reason = requireReasonFlag(values.reason);
      const draft = await readIndustryProfile(values.from!, IndustryDraftFile);
      if (draft.sources.some((source) => source.channel === 'facebook')) throw new UsageError('the draft lists a Facebook group: groups come from discovery, take it out');
      const created = await withSystemPool(cli, (pool) =>
        createSystemAdmin(pool).createIndustry({
          profile: draft.profile,
          sources: draft.sources.map((source) => ({ channel: source.channel, action: source.action, params: source.params, ...(source.why ? { note: source.why } : {}) })),
          priority: values.priority,
          reason,
          actor: values.actor?.trim() || defaultActor(cli.env),
        }),
      );
      cli.stdout(JSON.stringify(created));
      return 0;
    },
  },
  'system industries retire': {
    summary: 'Take an approved or pending industry out of the catalog, optionally moving its workspaces (hub_system, audited): <id> --reason R [--move-to <approved id>]',
    async run(argv, cli) {
      const { values, positionals } = parseArgs({
        args: argv,
        allowPositionals: true,
        strict: true,
        options: { 'move-to': { type: 'string' }, reason: { type: 'string' }, actor: { type: 'string' } },
      });
      const [id, ...extra] = positionals;
      if (!id || extra.length > 0) throw new UsageError('expected exactly one industry id');
      const reason = requireReasonFlag(values.reason);
      const moveTo = values['move-to']?.trim();
      if (moveTo === '') throw new UsageError('--move-to needs an industry id');
      const result = await withSystemPool(cli, (pool) =>
        createSystemAdmin(pool).retireIndustry({ id, reason, ...(moveTo ? { moveTo } : {}), actor: values.actor?.trim() || defaultActor(cli.env) }),
      );
      cli.stdout(JSON.stringify(result));
      return 0;
    },
  },
  'system pool feeds': {
    summary: 'List the shared industry pool feeds with their read state and post counts, soonest due first (hub_system, read-only)',
    async run(argv, cli) {
      parseArgs({ args: argv, strict: true, allowPositionals: false, options: {} });
      const rows = await withSystemPool(cli, (pool) => createSystemAdmin(pool).listPoolFeeds());
      // The industry ids are for the web back office; the CLI line keeps its count only.
      for (const { industryIds: _industryIds, ...row } of rows) cli.stdout(JSON.stringify(row));
      if (rows.length === 0) cli.stdout('no pool feeds');
      return 0;
    },
  },
  'group-discovery request': {
    summary: 'Search Facebook groups for an industry on the next discovery run (hub_system, audited): <industry-id> --reason R',
    async run(argv, cli) {
      const { id, reason, actor } = idAndReason(argv, cli, 'industry id');
      const row = await withSystemPool(cli, (pool) => createSystemAdmin(pool).requestGroupSearch({ industryId: id, reason, actor }));
      cli.stdout(JSON.stringify(row));
      return 0;
    },
  },
  'group-discovery report': {
    summary: 'List group candidates with their latest score per industry, and the searches of the last 7 days (hub_system, read-only): [--industry <id>]',
    async run(argv, cli) {
      const { values } = parseArgs({ args: argv, strict: true, allowPositionals: false, options: { industry: { type: 'string' } } });
      const industryId = values.industry?.trim();
      if (industryId === '') throw new UsageError('--industry needs an industry id');
      const report = await withSystemPool(cli, (pool) => createSystemAdmin(pool).groupDiscoveryReport(industryId ? { industryId } : {}));
      for (const candidate of report.candidates) cli.stdout(JSON.stringify({ candidate }));
      for (const search of report.searches) cli.stdout(JSON.stringify({ search }));
      if (report.candidates.length === 0 && report.searches.length === 0) cli.stdout('no candidates and no searches');
      return 0;
    },
  },
  'system industry-sources list': {
    summary: 'List the catalog sources the system reads for workspaces of an industry (hub_system): <industry-id>',
    async run(argv, cli) {
      const { positionals } = parseArgs({ args: argv, strict: true, allowPositionals: true, options: {} });
      const [industryId, ...extra] = positionals;
      if (!industryId || extra.length > 0) throw new UsageError('expected exactly one industry id');
      const rows = await withSystemPool(cli, (pool) => createSystemAdmin(pool).listIndustrySources(industryId));
      for (const row of rows) cli.stdout(JSON.stringify(row));
      if (rows.length === 0) cli.stdout('no sources');
      return 0;
    },
  },
  'system industry-sources add': {
    summary:
      'Add a read to an industry catalog (hub_system, audited): <industry-id> --channel C --action A --param k=v ... --reason R [--note N]',
    async run(argv, cli) {
      const { values, positionals } = parseArgs({
        args: argv,
        allowPositionals: true,
        strict: true,
        options: {
          channel: { type: 'string' },
          action: { type: 'string' },
          param: { type: 'string', multiple: true },
          note: { type: 'string' },
          reason: { type: 'string' },
          actor: { type: 'string' },
        },
      });
      const [industryId, ...extra] = positionals;
      if (!industryId || extra.length > 0) throw new UsageError('expected exactly one industry id');
      const channel = values.channel?.trim();
      const action = values.action?.trim();
      if (!channel || !action) throw new UsageError('--channel and --action are required');
      const params: Record<string, string> = {};
      for (const pair of values.param ?? []) {
        const at = pair.indexOf('=');
        if (at < 1) throw new UsageError(`--param must be key=value, got "${pair}"`);
        params[pair.slice(0, at)] = pair.slice(at + 1);
      }
      const reason = requireReasonFlag(values.reason);
      const row = await withSystemPool(cli, (pool) =>
        createSystemAdmin(pool).addIndustrySource({
          industryId,
          channel,
          action,
          params,
          note: values.note,
          reason,
          actor: values.actor?.trim() || defaultActor(cli.env),
        }),
      );
      cli.stdout(JSON.stringify(row));
      return 0;
    },
  },
  'system industry-sources set': {
    summary: 'Switch a source of an industry on or off (hub_system, audited): <id> --enabled true|false --reason R',
    async run(argv, cli) {
      const { values, positionals } = parseArgs({
        args: argv,
        allowPositionals: true,
        strict: true,
        options: { enabled: { type: 'string' }, reason: { type: 'string' }, actor: { type: 'string' } },
      });
      const [id, ...extra] = positionals;
      if (!id || extra.length > 0) throw new UsageError('expected exactly one industry source id');
      if (values.enabled !== 'true' && values.enabled !== 'false') throw new UsageError('--enabled must be true or false');
      const reason = requireReasonFlag(values.reason);
      const row = await withSystemPool(cli, (pool) =>
        createSystemAdmin(pool).setIndustrySource({ id, enabled: values.enabled === 'true', reason, actor: values.actor?.trim() || defaultActor(cli.env) }),
      );
      cli.stdout(JSON.stringify(row));
      return 0;
    },
  },
  'system industry-sources remove': {
    summary: 'Take a source out of an industry (hub_system, audited): <id> --reason R',
    async run(argv, cli) {
      const { id, reason, actor } = idAndReason(argv, cli, 'industry source id');
      const row = await withSystemPool(cli, (pool) => createSystemAdmin(pool).removeIndustrySource({ id, reason, actor }));
      cli.stdout(JSON.stringify(row));
      return 0;
    },
  },
  'system industry-sources sync': {
    summary: 'Report how many workspaces an industry catalog serves through the pool; nothing is copied to them (hub_system, audited): <industry-id> --reason R',
    async run(argv, cli) {
      const { id, reason, actor } = idAndReason(argv, cli, 'industry id');
      const result = await withSystemPool(cli, (pool) => createSystemAdmin(pool).syncIndustrySources({ industryId: id, reason, actor }));
      cli.stdout(JSON.stringify(result));
      return 0;
    },
  },
  'system users list': {
    summary: 'List accounts, oldest first (hub_system, audited)',
    async run(argv, cli) {
      const { values } = parseArgs({ args: argv, strict: true, allowPositionals: false, options: { actor: { type: 'string' } } });
      const rows = await withSystemPool(cli, (pool) => createSystemAdmin(pool).listUsers({ actor: values.actor?.trim() || defaultActor(cli.env) }));
      for (const row of rows) cli.stdout(JSON.stringify(row));
      if (rows.length === 0) cli.stdout('no accounts');
      return 0;
    },
  },
  'system users reset-link': {
    summary: 'Issue a one-time password reset token for an account, for a hub without mail (hub_system, audited): <user-id>',
    async run(argv, cli) {
      const { values, positionals } = parseArgs({ args: argv, strict: true, allowPositionals: true, options: { actor: { type: 'string' } } });
      const [userId, ...extra] = positionals;
      if (!userId || extra.length > 0) throw new UsageError('expected exactly one user id');
      const config = loadOrExit(loadResetLinkConfig, cli.env);
      const pool = createPool({ connectionString: config.SYSTEM_DATABASE_URL, max: 1, applicationName: 'hub-cli' }, cli.logger);
      try {
        const issue = createResetTokenIssuer(pool, { secret: config.BETTER_AUTH_SECRET, baseURL: config.BETTER_AUTH_URL });
        const issued = await createSystemAdmin(pool).issuePasswordReset({ userId, actor: values.actor?.trim() || defaultActor(cli.env), issue });
        // The page that takes it is `<BETTER_AUTH_URL>/reset-password?token=…`; the caller builds the
        // link on the origin the owner opens, which may not be BETTER_AUTH_URL.
        cli.stdout(JSON.stringify({ token: issued.token, expiresAt: issued.expiresAt.toISOString() }));
      } finally {
        await pool.end();
      }
      return 0;
    },
  },
  'system backfill': {
    summary: 'Run a registered data migration across workspaces (hub_system, audited): <name>',
    async run(argv, cli) {
      const { values, positionals } = parseArgs({
        args: argv,
        allowPositionals: true,
        strict: true,
        options: { actor: { type: 'string' } },
      });
      const [name, ...extra] = positionals;
      if (!name || extra.length > 0) throw new UsageError('expected exactly one backfill name');
      const backfill = cli.backfills.find((b) => b.name === name);
      if (!backfill) {
        const known = cli.backfills.map((b) => b.name).join(', ') || '(none registered)';
        throw new UsageError(`unknown backfill ${name}; known: ${known}`);
      }
      const changed = await withSystemPool(cli, (pool) =>
        runBackfillOnPool(pool, backfill, values.actor?.trim() || defaultActor(cli.env)),
      );
      cli.stdout(JSON.stringify({ backfill: name, changed }));
      return 0;
    },
  },
  'import-sqlite': {
    summary: 'Import the legacy collector DB into a workspace (hub_app, backed up first): --db F --workspace ID [--account N=ID]... [--config F]',
    async run(argv, cli) {
      const { values } = parseArgs({
        args: argv,
        strict: true,
        allowPositionals: false,
        options: {
          db: { type: 'string' },
          workspace: { type: 'string' },
          account: { type: 'string', multiple: true, default: [] },
          config: { type: 'string' },
          actor: { type: 'string' },
        },
      });
      const workspaceId = workspaceArg(values.workspace);
      const accounts = parseAccountFlags(values.account);
      const config = values.config ? await readLegacyConfig(values.config) : undefined;
      const legacy = readLegacyFile(cli, values.db, { backup: true });
      return withTenantDb(cli, async (tenantDb) => {
        const result = await importLegacy(tenantDb, legacy, {
          workspaceId,
          accounts,
          config,
          file: values.db!,
          actor: values.actor?.trim() || defaultActor(cli.env),
        });
        for (const warning of result.warnings) cli.stdout(`warning: ${warning}`);
        if (result.unmappedAccounts.length) {
          cli.stdout(`unmapped accounts (their opencli sources are disabled): ${result.unmappedAccounts.join(', ')}`);
        }
        const comparison = await tenantDb.withTenant(workspaceId, (tx) => compareLegacy(tx, legacy));
        for (const line of formatComparison(comparison)) cli.stdout(line);
        return comparison.ok ? 0 : 1;
      });
    },
  },
  'eval leads': {
    summary: 'Measure lead detection on a labelled JSONL file: --file F (--hub-llm | --ollama URL --model M | --provider ID --workspace ID) [--industry PROFILE.json] [--prompt detect@vN] [--not-leads EXAMPLES.jsonl]',
    async run(argv, cli) {
      const { values } = parseArgs({
        args: argv,
        strict: true,
        allowPositionals: false,
        options: {
          file: { type: 'string' },
          provider: { type: 'string' },
          workspace: { type: 'string' },
          ollama: { type: 'string' },
          model: { type: 'string' },
          'hub-llm': { type: 'boolean', default: false },
          prompt: { type: 'string', default: CURRENT_PROMPTS.detect },
          industry: { type: 'string' },
          'not-leads': { type: 'string' },
          actor: { type: 'string' },
        },
      });
      if (!values.file) throw new UsageError('--file <jsonl> is required');
      if (values['not-leads'] === '') throw new UsageError('--not-leads needs a JSONL file');
      const promptVersion = values.prompt;
      if (!promptVersion.startsWith('detect@') || !isPromptVersion(promptVersion)) throw new UsageError('--prompt must be a detect prompt version, e.g. detect@v1');
      if (needsIndustry(promptVersion) && values.industry === undefined) throw new UsageError(`${promptVersion} needs --industry <profile.json>`);
      const file = values.file;
      const industryFile = values.industry;
      const notLeadsFile = values['not-leads'];
      return evalModel(cli, { ...values, hubLlm: values['hub-llm'] }, async (routed) => {
        const posts = await readLabelledPosts(file);
        const industry = industryFile === undefined ? undefined : await readIndustryProfile(industryFile);
        const notLeads = notLeadsFile === undefined ? [] : await readNotLeads(notLeadsFile);
        const report = await evalLeads(posts, routed, { promptVersion, notLeads, ...(industry ? { industry } : {}) });
        for (const line of formatEvalReport(report, { model: routed.model, promptVersion, posts: posts.length })) cli.stdout(line);
        return report.aborted ? 1 : 0;
      });
    },
  },
  cutover: {
    summary: 'Cut a workspace over from the legacy collector: --workspace ID (--check --db F | --done --db F | --rollback)',
    async run(argv, cli) {
      const { values } = parseArgs({
        args: argv,
        strict: true,
        allowPositionals: false,
        options: {
          workspace: { type: 'string' },
          db: { type: 'string' },
          check: { type: 'boolean', default: false },
          done: { type: 'boolean', default: false },
          rollback: { type: 'boolean', default: false },
          actor: { type: 'string' },
        },
      });
      const workspaceId = workspaceArg(values.workspace);
      if ([values.check, values.done, values.rollback].filter(Boolean).length !== 1) {
        throw new UsageError('give exactly one of --check, --done, --rollback');
      }
      const actor = values.actor?.trim() || defaultActor(cli.env);
      if (values.rollback) {
        const result = await withTenantDb(cli, (tenantDb) => rollbackCutover(tenantDb, { workspaceId, actor }));
        cli.stdout(result.changed ? 'cutover rolled back: the hub no longer collects for this workspace' : 'cutover was not done; nothing changed');
        return 0;
      }
      const legacy = readLegacyFile(cli, values.db, { backup: false });
      return withTenantDb(cli, async (tenantDb) => {
        if (values.check) {
          const check = await checkCutover(tenantDb, workspaceId, legacy);
          for (const line of formatComparison(check.comparison)) cli.stdout(line);
          cli.stdout(`cutover_done: ${check.cutoverDone}`);
          return check.comparison.ok ? 0 : 1;
        }
        const result = await completeCutover(tenantDb, { workspaceId, legacy, file: values.db!, actor });
        for (const line of formatComparison(result.comparison)) cli.stdout(line);
        if (!result.comparison.ok) {
          cli.stdout('cutover refused: the check does not match; cutover_done stays false');
          return 1;
        }
        cli.stdout(result.changed ? 'cutover done: the hub collects for this workspace' : 'cutover was already done; nothing changed');
        return 0;
      });
    },
  },
};

/**
 * The hub's own model for `task`, from `HUB_LLM_*`, as the hub routes it. Null when a variable is
 * wrong, after naming the variables (never a value: the key stays out of the output) on stderr.
 */
function hubModel(cli: CliContext, task: LlmTask, what: string): RoutedModel | null {
  let config: HubLlmConfig | null;
  try {
    config = loadHubLlmCliConfig(cli.env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    cli.stderr(err.message);
    return null;
  }
  if (!config) throw new UsageError(`${what} needs HUB_LLM_KIND and the HUB_LLM_* settings the hub runs on`);
  if (config.legacy) cli.stderr('warning: HUB_OLLAMA_URL and HUB_CLASSIFY_MODEL are deprecated: set HUB_LLM_KIND=ollama, HUB_LLM_BASE_URL and HUB_LLM_MODEL_CLASSIFY');
  const client = createHubModels(config)[task];
  if (!client) throw new Error(`the hub models have no ${task} client`);
  return { providerId: null, model: config.models[task], client };
}

/**
 * The model `hub eval leads` asks: the hub's own provider from `HUB_LLM_*` (its detect model), an
 * Ollama server given on the command line, or a provider stored in a workspace (its key read as an
 * audited `secret.read`, its URL checked like the hub does). No key is ever printed.
 */
async function evalModel(
  cli: CliContext,
  values: { provider?: string; workspace?: string; ollama?: string; model?: string; actor?: string; hubLlm: boolean },
  run: (routed: RoutedModel) => Promise<number>,
): Promise<number> {
  if (values.hubLlm) {
    if (values.ollama !== undefined || values.provider !== undefined || values.workspace !== undefined || values.model !== undefined) {
      throw new UsageError('--hub-llm reads its provider and models from HUB_LLM_*; give it without --ollama, --model, --provider or --workspace');
    }
    const routed = hubModel(cli, 'detect', '--hub-llm');
    return routed ? run(routed) : 1;
  }
  if (values.ollama !== undefined) {
    if (values.provider !== undefined || values.workspace !== undefined) throw new UsageError('give either --ollama with --model, or --provider with --workspace');
    let url: URL;
    try {
      url = new URL(values.ollama);
    } catch {
      throw new UsageError('--ollama must be an http(s) URL');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new UsageError('--ollama must be an http(s) URL');
    const model = values.model?.trim();
    if (!model) throw new UsageError('--ollama needs --model <name>');
    return run({ providerId: null, model, client: createOllamaClient({ baseUrl: url.toString(), model }) });
  }
  if (values.provider === undefined) throw new UsageError('give --hub-llm, --ollama <url> --model <name>, or --provider <id> --workspace <id>');
  if (values.model !== undefined) throw new UsageError('--model goes with --ollama; a stored provider has its own model');
  if (!UUID.test(values.provider)) throw new UsageError('--provider <id> must be the provider uuid');
  const workspaceId = workspaceArg(values.workspace);
  const config = loadOrExit(loadEvalCliConfig, cli.env);
  const pool = createPool({ connectionString: config.DATABASE_URL, max: 1, applicationName: 'hub-cli' }, cli.logger);
  try {
    await assertConnectionRole(pool, { bypassRls: false });
    const tenantDb = createTenantDb(pool);
    const secrets = createSecrets(config.HUB_KEK);
    const guard = createUrlGuard({ allowedHosts: config.LLM_ALLOWED_HOSTS });
    const actor = { type: 'system' as const, id: values.actor?.trim() || defaultActor(cli.env) };
    const routed = await tenantDb.withTenant(workspaceId, async (tx) => {
      const provider = await findProvider(tx, values.provider!);
      return provider ? providerModel(tx, secrets, provider, { guard, actor }) : null;
    });
    if (!routed) {
      cli.stderr('no such LLM provider in this workspace');
      return 1;
    }
    return await run(routed);
  } finally {
    await pool.end();
  }
}

function requireReasonFlag(value: string | undefined): string {
  const reason = value?.trim();
  if (!reason) throw new UsageError('--reason is required');
  return reason;
}

/** `<id> --reason R [--actor A]`, the shape of the commands that act on one catalog row. */
function idAndReason(argv: string[], cli: CliContext, what: string): { id: string; reason: string; actor: string } {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: { reason: { type: 'string' }, actor: { type: 'string' } },
  });
  const [id, ...extra] = positionals;
  if (!id || extra.length > 0) throw new UsageError(`expected exactly one ${what}`);
  return { id, reason: requireReasonFlag(values.reason), actor: values.actor?.trim() || defaultActor(cli.env) };
}

async function reviewIndustry(argv: string[], cli: CliContext, decision: 'approved' | 'rejected'): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: { reason: { type: 'string' }, actor: { type: 'string' } },
  });
  const [id, ...extra] = positionals;
  if (!id || extra.length > 0) throw new UsageError('expected exactly one industry id');
  const reason = values.reason?.trim();
  if (!reason) throw new UsageError('--reason is required');
  const row = await withSystemPool(cli, (pool) =>
    createSystemAdmin(pool).reviewIndustry({ id, decision, reason, actor: values.actor?.trim() || defaultActor(cli.env) }),
  );
  cli.stdout(JSON.stringify(row));
  return 0;
}

function usage(): string {
  const lines = Object.entries(commands).map(([name, command]) => `  ${name.padEnd(30)} ${command.summary}`);
  return ['Usage: hub <command> [options]', '', 'Commands:', ...lines].join('\n');
}

/** Resolve `hub <word> [<word> [<word>]]` to a command, so groups such as `system industry-sources add` fit the table. */
function resolve(argv: string[]): { command: Command; rest: string[] } | null {
  const [first, second, third, fourth] = argv;
  if (first && second && third && fourth && commands[`${first} ${second} ${third} ${fourth}`]) {
    return { command: commands[`${first} ${second} ${third} ${fourth}`]!, rest: argv.slice(4) };
  }
  if (first && second && third && commands[`${first} ${second} ${third}`]) return { command: commands[`${first} ${second} ${third}`]!, rest: argv.slice(3) };
  if (first && second && commands[`${first} ${second}`]) return { command: commands[`${first} ${second}`]!, rest: argv.slice(2) };
  if (first && commands[first]) return { command: commands[first], rest: argv.slice(1) };
  return null;
}

/** `overrides` lets tests inject the environment, backfills and output sinks. */
export async function main(argv: string[], overrides: Partial<CliContext> = {}): Promise<number> {
  const cli: CliContext = {
    env: process.env,
    backfills: registeredBackfills,
    logger: overrides.logger ?? createLogger({ name: 'hub-cli' }),
    stdout: (line) => process.stdout.write(`${line}\n`),
    stderr: (line) => process.stderr.write(`${line}\n`),
    ...overrides,
  };
  const resolved = resolve(argv);
  if (!resolved) {
    cli.stderr(usage());
    return argv.length === 0 || argv[0] === '--help' || argv[0] === 'help' ? 0 : 2;
  }
  try {
    return await resolved.command.run(resolved.rest, cli);
  } catch (err) {
    // parseArgs rejects unknown or malformed flags with ERR_PARSE_ARGS_* codes.
    const code = (err as { code?: unknown }).code;
    if (err instanceof UsageError || (typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS'))) {
      cli.stderr((err as Error).message);
      return 2;
    }
    if (err instanceof WorkspaceNotFoundError || err instanceof UserNotFoundError || err instanceof WorkspaceNotRestorableError || err instanceof IndustryNotPendingError || err instanceof IndustryChangeError || err instanceof IndustrySourceError || err instanceof GroupDiscoveryError || err instanceof OperatorError || err instanceof EvalFileError) {
      cli.stderr(err.message);
      return 1;
    }
    cli.logger.error({ err }, 'command failed');
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
