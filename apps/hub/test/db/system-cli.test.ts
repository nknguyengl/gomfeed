import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { main, type CliContext } from '../../src/cli.ts';
import type { Backfill } from '../../src/platform/db/migrate-data.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { seedWorkspace } from './helpers.ts';

const A = randomUUID();
const B = randomUUID();
let systemPool: pg.Pool;

interface Run {
  code: number;
  stdout: string[];
  stderr: string[];
}

async function hub(argv: string[], overrides: Partial<CliContext> = {}): Promise<Run> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(argv, {
    env: { SYSTEM_DATABASE_URL: inject('systemUrl'), USER: 'tester' },
    logger: createLogger({ name: 'cli-test', level: 'fatal' }),
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
    ...overrides,
  });
  return { code, stdout, stderr };
}

async function audit(workspaceId: string, action: string) {
  const { rows } = await systemPool.query<{ actor_type: string; actor_id: string; metadata: Record<string, unknown> }>(
    'select actor_type, actor_id, metadata from audit_log where workspace_id = $1 and action = $2',
    [workspaceId, action],
  );
  return rows;
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  await seedWorkspace(systemPool, A, 'CliA');
  await seedWorkspace(systemPool, B, 'CliB');
});

afterAll(async () => {
  await systemPool?.end();
});

describe('hub system environment', () => {
  it('never prints the connection string when the environment is wrong', async () => {
    const stderr: string[] = [];
    const exit = new Error('exit');
    const original = process.exit;
    const originalWrite = process.stderr.write.bind(process.stderr);
    // loadOrExit writes to process.stderr and exits; capture both for this one call.
    process.exit = ((code?: number) => {
      throw Object.assign(exit, { code });
    }) as typeof process.exit;
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderr.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    try {
      const run = await hub(['system', 'restore-workspace', A, '--reason', 'bad env'], {
        env: { SYSTEM_DATABASE_URL: 'mysql://user:leaky-password@db/hub' },
      });
      expect(run.code).toBe(1);
    } finally {
      process.exit = original;
      process.stderr.write = originalWrite;
    }
    expect(stderr.join('')).toContain('SYSTEM_DATABASE_URL (invalid)');
    expect(stderr.join('')).not.toContain('leaky-password');
  });
});

describe('hub system backfill', () => {
  const touchSettings: Backfill = {
    name: 'touch-settings',
    minRows: 2,
    async run(tx) {
      const result = await tx.execute(sql`update workspace_settings set updated_at = now() where workspace_id in (${A}, ${B})`);
      return result.rowCount ?? 0;
    },
  };
  const tooFew: Backfill = { name: 'too-few', minRows: 1, run: async () => 0 };

  it('runs a registered backfill across workspaces as hub_system and audits it', async () => {
    const run = await hub(['system', 'backfill', 'touch-settings'], { backfills: [touchSettings] });
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout[0]!)).toEqual({ backfill: 'touch-settings', changed: 2 });
    const { rows } = await systemPool.query<{ actor_id: string }>(
      `select actor_id from audit_log where action = 'system.write' and metadata->>'reason' = 'backfill:touch-settings'`,
    );
    expect(rows).toEqual([{ actor_id: 'cli:tester' }]);
  });

  it('fails an unknown name with 2 and a backfill below minRows with 1', async () => {
    const unknown = await hub(['system', 'backfill', 'nope'], { backfills: [touchSettings] });
    expect(unknown.code).toBe(2);
    expect(unknown.stderr.join('\n')).toContain('known: touch-settings');
    expect((await hub(['system', 'backfill', 'too-few'], { backfills: [tooFew] })).code).toBe(1);
  });
});

describe('hub system industries', () => {
  async function propose(workspaceId: string, nameEn: string): Promise<string> {
    const { rows } = await systemPool.query<{ id: string }>(
      `insert into industries (name_vi, name_en, lead_definition, score_criteria, default_keywords, default_service_profile, status, created_by_workspace_id)
       values ($2, $2, 'Someone who wants to buy this service for themselves.',
               '{"realClient":"a","budgetOrDeadline":"b","serviceMatch":"c","detail":"d"}', '{}', '{"services":[],"tone":"Lịch sự.","notes":""}', 'pending', $1)
       returning id`,
      [workspaceId, nameEn],
    );
    return rows[0]!.id;
  }

  it('lists the catalog by status, approves and rejects pending industries, and audits each review', async () => {
    const approved = await propose(A, 'CLI approve me');
    const rejected = await propose(B, 'CLI reject me');

    const shown = await hub(['system', 'industries', 'show', approved]);
    expect(shown.code).toBe(0);
    expect(JSON.parse(shown.stdout.join('\n'))).toMatchObject({
      id: approved,
      status: 'pending',
      createdByWorkspaceId: A,
      leadDefinition: 'Someone who wants to buy this service for themselves.',
      scoreCriteria: { realClient: 'a' },
      defaultServiceProfile: { tone: 'Lịch sự.' },
    });
    const unknown = await hub(['system', 'industries', 'show', randomUUID()]);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr.join('\n')).toContain('industry not found');

    const pending = await hub(['system', 'industries', 'list', '--status', 'pending']);
    expect(pending.code).toBe(0);
    const ids = pending.stdout.map((line) => (JSON.parse(line) as { id: string }).id);
    expect(ids).toEqual(expect.arrayContaining([approved, rejected]));

    const ok = await hub(['system', 'industries', 'approve', approved, '--reason', 'good profile']);
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.stdout[0]!)).toMatchObject({ id: approved, status: 'approved', reviewedBy: 'cli:tester' });
    expect((await hub(['system', 'industries', 'reject', rejected, '--reason', 'duplicate of another'])).code).toBe(0);

    expect(await audit(A, 'industry.approved')).toEqual([{ actor_type: 'system', actor_id: 'cli:tester', metadata: { nameEn: 'CLI approve me', nameVi: 'CLI approve me', reason: 'good profile' } }]);
    expect(await audit(B, 'industry.rejected')).toHaveLength(1);
    expect((await audit(A, 'system.write')).some((row) => row.metadata.reason === 'review industry: good profile')).toBe(true);

    const listed = await hub(['system', 'industries', 'list', '--status', 'approved']);
    expect(listed.stdout.map((line) => (JSON.parse(line) as { id: string }).id)).toContain(approved);
  });

  it('refuses a review of an industry that is not pending, and bad arguments', async () => {
    const id = await propose(A, 'CLI twice');
    expect((await hub(['system', 'industries', 'approve', id, '--reason', 'first'])).code).toBe(0);
    const again = await hub(['system', 'industries', 'reject', id, '--reason', 'second']);
    expect(again.code).toBe(1);
    expect(again.stderr.join('\n')).toContain('is approved, not pending');
    const missing = await hub(['system', 'industries', 'approve', randomUUID(), '--reason', 'nope']);
    expect(missing.code).toBe(1);
    expect(missing.stderr.join('\n')).toContain('industry not found');
    expect((await hub(['system', 'industries', 'approve', id])).code).toBe(2);
    expect((await hub(['system', 'industries', 'list', '--status', 'draft'])).code).toBe(2);
  });
});
