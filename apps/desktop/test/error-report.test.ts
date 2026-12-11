import { describe, expect, it } from 'vitest';
import { errorReport } from '../ui/src/lib/error-report';

describe('the error details a member copies', () => {
  const at = new Date(Date.UTC(2026, 11, 11, 8, 30, 0));

  it('carries the version, the computer, the time, the code and the words', () => {
    const report = errorReport({ code: 'BACKUP_FAILED', detail: 'pg_dump: exit 1' }, '0.2.0', at);
    const lines = report.split('\n');
    expect(lines[0]).toBe('Gomfeed 0.2.0');
    expect(lines[1]).toMatch(/^OS: \S/);
    expect(lines[2]).toBe('Time: 2026-12-11T08:30:00.000Z');
    expect(lines[3]).toBe('Code: BACKUP_FAILED');
    expect(lines.at(-1)).toBe('pg_dump: exit 1');
  });

  it('leaves out what it does not know', () => {
    const report = errorReport({ detail: 'line one' }, '', at);
    expect(report).toContain('Gomfeed unknown');
    expect(report).not.toContain('Code:');
    expect(errorReport({ code: 'X', detail: '' }, '1.0.0', at).endsWith('Code: X')).toBe(true);
  });
});
