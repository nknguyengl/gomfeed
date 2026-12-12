import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const run = promisify(execFile);
const cli = path.resolve(import.meta.dirname, '../../src/cli.ts');

describe('hub CLI', () => {
  // Loading the CLI from source takes seconds on a cold runner: give the test the child's own limit.
  it('prints help from source without a build, a database or the Nest app', { timeout: 20_000 }, async () => {
    const { stdout: out, stderr } = await run(process.execPath, [cli, '--help'], { env: { PATH: process.env.PATH ?? '' }, timeout: 20_000 });
    const stdout = out + stderr;
    expect(stdout).toContain('Usage: hub <command>');
    expect(stdout).toContain('migrate');
    expect(stdout).toContain('prestart');
    expect(stdout).toContain('system restore-workspace');
    expect(stdout).toContain('eval leads');
    expect(stdout).toContain('--hub-llm');
    expect(stdout).toContain('backup');
    expect(stdout).toContain('system check-secrets');
    expect(stdout).toContain('system users list');
    expect(stdout).toContain('system users reset-link');
    expect(stdout).toContain('config check');
    expect(stdout).toContain('llm check');
    expect(stdout).not.toContain('system invites');
    expect(stdout).not.toContain('mark-verified');
  });
});
