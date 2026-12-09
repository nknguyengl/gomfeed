import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { pgDumpInvocation } from '../../src/platform/db/migrate.ts';
import { defineJob, defineSchedule } from '../../src/platform/jobs.ts';

describe('pgDumpInvocation', () => {
  it('dumps as hub_backup and keeps the password off the command line', () => {
    const { args, env } = pgDumpInvocation({
      connectionString: 'postgres://hub_owner:p%40ss-not-real@db.internal:5433/hub',
      file: '/var/backups/hub-1.dump',
    });
    expect(args).toContain('--role=hub_backup');
    expect(args).toContain('--format=custom');
    expect(args).toContain('--file=/var/backups/hub-1.dump');
    expect(args.join(' ')).not.toContain('not-real');
    expect(args).toContain('--dbname=postgres://hub_owner@db.internal:5433/hub');
    expect(env).toEqual({ PGPASSWORD: 'p@ss-not-real' });
  });
});

describe('defineJob', () => {
  const noop = async () => undefined;

  it('accepts only workspaceId plus declared uuid ids', () => {
    const job = defineJob({ name: 'leads.score', ids: { leadId: z.uuid() }, load: async () => null, handle: noop });
    const ok = { workspaceId: crypto.randomUUID(), leadId: crypto.randomUUID() };
    expect(job.payload.parse(ok)).toEqual(ok);
    expect(() => job.payload.parse({ ...ok, text: 'free text is not allowed' })).toThrow();
    expect(() => job.payload.parse({ ...ok, leadId: 'not-a-uuid' })).toThrow();
    expect(() => job.payload.parse({ leadId: ok.leadId })).toThrow();
  });

  it('rejects names pg-boss or the dead-letter suffix would trip over', () => {
    expect(() => defineJob({ name: 'Bad Name', ids: {}, load: async () => null, handle: noop })).toThrow(TypeError);
  });

  it('applies queue defaults with overrides', () => {
    const job = defineJob({ name: 'x.y', ids: {}, queue: { retryLimit: 9 }, load: async () => null, handle: noop });
    expect(job.queue.retryLimit).toBe(9);
    expect(job.queue.retentionSeconds).toBeGreaterThan(0);
  });
});

describe('defineSchedule', () => {
  const run = async () => undefined;

  it('normalises a five-field cron', () => {
    expect(defineSchedule({ name: 'agents.reap', cron: ' *  * * * * ', run }).cron).toBe('* * * * *');
    expect(defineSchedule({ name: 'a.b', cron: '*/5 0-6 1,15 * *', run }).cron).toBe('*/5 0-6 1,15 * *');
  });

  it('rejects bad names and cron expressions', () => {
    expect(() => defineSchedule({ name: 'Bad Name', cron: '* * * * *', run })).toThrow(TypeError);
    expect(() => defineSchedule({ name: 'a.b', cron: '* * * *', run })).toThrow(TypeError);
    expect(() => defineSchedule({ name: 'a.b', cron: '@hourly * * * *', run })).toThrow(TypeError);
  });
});
