import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { main } from '../../src/cli.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { seedWorkspace } from './helpers.ts';
import { newIndustry } from './pool-helpers.ts';

let systemPool: pg.Pool;

async function hub(argv: string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(argv, {
    env: { SYSTEM_DATABASE_URL: inject('systemUrl'), USER: 'tester' },
    logger: createLogger({ name: 'cli-test', level: 'fatal' }),
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  return { code, stdout, stderr };
}

/** An approved industry a workspace uses: the finder searches it. */
async function liveIndustry(): Promise<string> {
  const industryId = await newIndustry(systemPool, `CLI discovery ${randomUUID().slice(0, 8)}`);
  const workspaceId = randomUUID();
  await seedWorkspace(systemPool, workspaceId, 'GroupCli');
  await systemPool.query(
    `insert into lead_settings (workspace_id, industry_id, keywords, min_score, stale_after_hours, service_profile)
     values ($1, $2, '{}', 0.5, 72, '{"services":[],"tone":"","notes":""}')`,
    [workspaceId, industryId],
  );
  return industryId;
}

beforeAll(() => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
});

afterAll(async () => {
  await systemPool?.end();
});

describe('hub group-discovery request', () => {
  it('asks for the industry on the next run, audited with the reason and the operator', async () => {
    const industryId = await liveIndustry();
    const run = await hub(['group-discovery', 'request', industryId, '--reason', 'first rollout']);
    expect(run).toMatchObject({ code: 0, stderr: [] });
    expect(JSON.parse(run.stdout[0]!)).toMatchObject({ industryId, requestedAt: expect.any(String) });

    const { rows } = await systemPool.query('select requested_at from group_discovery_industries where industry_id = $1', [industryId]);
    expect(rows[0]?.requested_at).toBeInstanceOf(Date);
    const audits = await systemPool.query<{ actor_id: string; metadata: { reason: string } }>(
      `select actor_id, metadata from audit_log where action = 'system.write' and metadata->>'reason' = $1`,
      ['request a group discovery search: first rollout'],
    );
    expect(audits.rows.map((r) => r.actor_id)).toContain('cli:tester');
  });

  it('refuses an industry the finder would not search, and a request without a reason', async () => {
    const unused = await newIndustry(systemPool, `CLI unused ${randomUUID().slice(0, 8)}`);
    expect(await hub(['group-discovery', 'request', unused, '--reason', 'try it'])).toMatchObject({
      code: 1,
      stderr: [`no workspace uses industry ${unused} and it is not priority, so it is not searched`],
    });
    expect((await hub(['group-discovery', 'request', randomUUID(), '--reason', 'try it'])).code).toBe(1);
    expect((await hub(['group-discovery', 'request', unused])).code).toBe(2);
    const { rows } = await systemPool.query('select 1 from group_discovery_industries where industry_id = $1', [unused]);
    expect(rows).toEqual([]);
  });
});

describe('hub group-discovery report', () => {
  it('lists the candidates of an industry with their latest score per industry, and its searches', async () => {
    const industryId = await liveIndustry();
    const other = await liveIndustry();
    const key = `cli-group-${randomUUID().slice(0, 8)}`;
    const { rows } = await systemPool.query<{ id: string }>(
      `insert into group_candidates (channel, group_key, title, found_by, found_industry_id, state, probe_count)
       values ('facebook', $1, 'Hội CLI', 'search', $2, 'probed', 1) returning id`,
      [key, industryId],
    );
    await systemPool.query(
      `insert into group_candidate_scores (candidate_id, industry_id, kind, sample_size, buyer_posts, verdict, reason, scored_at) values
         ($1, $2, 'probe', 20, 2, 'rejected', '2/20 buyer posts', now() - interval '1 hour'),
         ($1, $2, 'probe', 20, 4, 'admitted', '4/20 buyer posts', now()),
         ($1, $3, 'probe', 20, 1, 'rejected', '1/20 buyer posts', now())`,
      [rows[0]!.id, industryId, other],
    );
    await systemPool.query(`insert into group_searches (industry_id, query, engine, ok, result_count) values ($1, 'hỏi thợ cli', 'some-engine', true, 3)`, [industryId]);

    const run = await hub(['group-discovery', 'report', '--industry', industryId]);
    expect(run.code).toBe(0);
    const lines = run.stdout.map((l) => JSON.parse(l) as Record<string, Record<string, unknown>>);
    const candidate = lines.find((l) => l.candidate?.key === key)?.candidate;
    expect(candidate).toMatchObject({ title: 'Hội CLI', state: 'probed', foundBy: 'search', probeCount: 1 });
    expect((candidate!.scores as { industryId: string; verdict: string; buyerPosts: number }[]).map((s) => [s.industryId, s.verdict, s.buyerPosts]).sort()).toEqual(
      [
        [industryId, 'admitted', 4],
        [other, 'rejected', 1],
      ].sort(),
    );
    expect(lines.filter((l) => l.search).map((l) => l.search)).toEqual([expect.objectContaining({ industryId, query: 'hỏi thợ cli', ok: true, resultCount: 3 })]);

    // An industry nothing was found or searched for yet; a malformed id is refused.
    const unrelated = await liveIndustry();
    expect(await hub(['group-discovery', 'report', '--industry', unrelated])).toMatchObject({ code: 0, stdout: ['no candidates and no searches'] });
    expect((await hub(['group-discovery', 'report', '--industry', 'not-an-id'])).code).toBe(1);
  });
});
