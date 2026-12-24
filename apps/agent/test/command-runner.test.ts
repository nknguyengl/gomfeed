import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentError } from '../src/agent-error.ts';
import { CommandError, createCommandRunner, createSpawn, defaultSpawn, hostEnv } from '../src/command-runner.ts';
import { PROFILE, envelope, fakeSpawn, tempDir, waitFor } from './helpers.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A child that writes its pid to `file` once it is ready, then idles; optionally ignoring SIGTERM. */
function idleChild(ignoreTerm: boolean): { args: string[]; pid: () => number | null; ready: () => boolean } {
  const { dir, cleanup } = tempDir();
  cleanups.push(cleanup);
  const file = join(dir, 'pid');
  const script = [
    ignoreTerm ? "process.on('SIGTERM', () => {});" : '',
    `process.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(file)}, String(process.pid));`,
    'setInterval(() => {}, 1000);',
  ].join('\n');
  return {
    args: ['-e', script],
    ready: () => existsSync(file) && readFileSync(file, 'utf8').length > 0,
    pid: () => (existsSync(file) ? Number(readFileSync(file, 'utf8')) : null),
  };
}

describe('hostEnv', () => {
  it('drops the agent\'s own settings and names the browsers directory and commands entry', () => {
    const base = { HOME: '/Users/me', PATH: '/bin', GOMFEED_AGENT_HOME: '/data', AGENT_INSTALL_ROOT: '/install', AGENT_VERSION: '1.0.0', GOMFEED_BROWSERS_DIR: '/elsewhere' };
    const env = hostEnv(base, { browsersDir: '/local/browsers', commandsEntry: '/v/browser-commands/index.js' });
    expect(env).toEqual({ HOME: '/Users/me', PATH: '/bin', GOMFEED_BROWSERS_DIR: '/local/browsers', GOMFEED_COMMANDS_ENTRY: '/v/browser-commands/index.js' });
  });
});

const DIRS = { hostEntry: '/v/command-host.mjs', browsersDir: '/local/browsers', commandsEntry: '/v/browser-commands/index.js' };

describe('createCommandRunner', () => {
  it('runs node with the host, the profile and the flags, and returns rows and warnings', async () => {
    const fake = fakeSpawn(() => envelope([{ id: 1 }, 'oops', { id: 2 }]));
    const runner = createCommandRunner({ ...DIRS, spawn: fake.spawn, baseEnv: () => ({ HOME: '/Users/me' }) });
    const res = await runner.run('facebook', 'home-feed', { limit: 5 }, PROFILE);
    expect(res).toEqual({ rows: [{ id: 1 }, { id: 2 }], warnings: ['skipped row 1: not an object'] });
    const call = fake.calls[0]!;
    expect(call.cmd).toBe(process.execPath);
    expect(call.args).toEqual(['/v/command-host.mjs', `--profile=${PROFILE}`, 'facebook', 'home-feed', '--limit=5', '-f', 'json']);
    expect(call.opts.env).toEqual({ HOME: '/Users/me', GOMFEED_BROWSERS_DIR: '/local/browsers', GOMFEED_COMMANDS_ENTRY: '/v/browser-commands/index.js' });
  });

  it('passes positionals after --, so a text starting with "-" stays a value', async () => {
    const fake = fakeSpawn(() => envelope([]));
    await createCommandRunner({ ...DIRS, spawn: fake.spawn }).run('twitter', 'reply', {}, PROFILE, undefined, ['https://x.com/a/status/1', '-1 for this']);
    expect(fake.calls[0]!.args.slice(-3)).toEqual(['--', 'https://x.com/a/status/1', '-1 for this']);
  });

  it('keeps at most maxRows rows', async () => {
    const fake = fakeSpawn(() => envelope(Array.from({ length: 5 }, (_, i) => ({ i }))));
    const res = await createCommandRunner({ ...DIRS, spawn: fake.spawn, maxRows: 3 }).run('reddit', 'home-feed', {}, PROFILE);
    expect(res.rows).toHaveLength(3);
    expect(res.warnings).toEqual(['kept the first 3 of 5 rows']);
  });

  it('maps exit codes and SC_ codes to error codes, keeping what the host said', async () => {
    const run = (exitCode: number, error: unknown = { message: 'x' }) =>
      createCommandRunner({
        ...DIRS,
        spawn: async () => ({ exitCode, stdout: JSON.stringify({ ok: false, error }), stderr: '', timedOut: false, aborted: false }),
      }).run('facebook', 'home-feed', {}, PROFILE);
    await expect(run(77)).rejects.toMatchObject({ code: 'NEED_LOGIN' });
    await expect(run(78, { code: 'SC_NEED_SETUP', message: 'Google Chrome is not installed' })).rejects.toMatchObject({ code: 'NEED_SETUP' });
    await expect(run(75, { code: 'SC_BUSY', message: 'profile in use' })).rejects.toMatchObject({ code: 'BUSY', hostCode: 'SC_BUSY', exitCode: 75 });
    await expect(run(75, { code: 'TIMEOUT', message: 'page.goto: Timeout' })).rejects.toMatchObject({ code: 'TIMEOUT' });
    await expect(run(1, { message: 'checkpoint required' })).rejects.toMatchObject({ code: 'CHECKPOINT' });
    await expect(run(66)).resolves.toEqual({ rows: [], warnings: [] });
    await expect(run(66, { code: 'SC_NOT_MEMBER', message: 'x' })).resolves.toEqual({ rows: [], warnings: ['NOT_MEMBER'] });
    await expect(run(66, { code: 'SC_SUSPECT_EMPTY', message: 'x' })).resolves.toEqual({ rows: [], warnings: ['SUSPECT_EMPTY'] });
    await expect(run(66, { code: 'SC_SOMETHING_NEW', message: 'x' })).resolves.toEqual({ rows: [], warnings: [] });
    const other = await run(1, { code: 'COMMAND_EXEC', message: 'boom' }).catch((e: unknown) => e);
    expect(other).toBeInstanceOf(CommandError);
    expect(other).toMatchObject({ code: 'UPSTREAM_BROKEN', hostCode: 'COMMAND_EXEC', message: 'boom' });
  });

  it('reports a host that printed nothing by its last stderr line or exit status', async () => {
    const run = (stderr: string) =>
      createCommandRunner({ ...DIRS, spawn: async () => ({ exitCode: 1, stdout: '', stderr, timedOut: false, aborted: false }) }).run('x', 'y', {}, PROFILE);
    await expect(run('warn\nError: Cannot find module playwright-core\n')).rejects.toMatchObject({ code: 'UPSTREAM_BROKEN', message: 'Error: Cannot find module playwright-core', hostCode: null });
    await expect(run('')).rejects.toMatchObject({ message: 'the command host exited with 1' });
  });

  it('reports a timeout and a cancel distinctly', async () => {
    const mk = (r: { timedOut: boolean; aborted: boolean }) =>
      createCommandRunner({ ...DIRS, spawn: async () => ({ exitCode: null, stdout: '', stderr: '', ...r }) }).run('x', 'y', {}, PROFILE);
    await expect(mk({ timedOut: true, aborted: false })).rejects.toMatchObject({ code: 'TIMEOUT' });
    await expect(mk({ timedOut: false, aborted: true })).rejects.toMatchObject({ code: 'INTERRUPTED' });
    await expect(mk({ timedOut: false, aborted: true })).rejects.toBeInstanceOf(AgentError);
  });
});

describe('defaultSpawn', () => {
  it('kills the child when the signal aborts', async () => {
    const controller = new AbortController();
    const started = Date.now();
    const pending = defaultSpawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { env: process.env, timeoutMs: 60_000, signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    const res = await pending;
    expect(res.aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('kills the child on timeout', async () => {
    const res = await defaultSpawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { env: process.env, timeoutMs: 200 });
    expect(res.timedOut).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('escalates to SIGKILL when the child ignores SIGTERM, and settles only once it has exited', async () => {
    const child = idleChild(true);
    const controller = new AbortController();
    const pending = createSpawn({ graceMs: 300 })(process.execPath, child.args, { env: process.env, timeoutMs: 60_000, signal: controller.signal });
    await waitFor(child.ready, 10_000);
    const pid = child.pid()!;
    const abortedAt = Date.now();
    controller.abort();
    const res = await pending;
    expect(res.aborted).toBe(true);
    expect(Date.now() - abortedAt).toBeGreaterThanOrEqual(250);
    expect(isAlive(pid)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('on agent shutdown, kills the child at once instead of waiting out the SIGTERM grace', async () => {
    const child = idleChild(true);
    const job = new AbortController();
    const shutdown = new AbortController();
    const spawn = createSpawn({ graceMs: 30_000, hardStop: shutdown.signal });
    const pending = spawn(process.execPath, child.args, { env: process.env, timeoutMs: 60_000, signal: job.signal });
    await waitFor(child.ready, 10_000);
    const pid = child.pid()!;
    const stoppedAt = Date.now();
    // The order `gomfeed run` produces: the job is aborted by the shutdown, then the hard stop fires.
    job.abort();
    shutdown.abort();
    const res = await pending;
    expect(res.aborted).toBe(true);
    expect(Date.now() - stoppedAt).toBeLessThan(950);
    expect(isAlive(pid)).toBe(false);
  });

  it('kills the whole process tree with taskkill on Windows', async () => {
    const child = idleChild(false);
    const calls: { file: string; args: string[] }[] = [];
    const controller = new AbortController();
    const spawn = createSpawn({
      platform: 'win32',
      // Stands in for taskkill so the branch runs everywhere: it kills the pid it was given.
      execFile: (file, args, cb) => {
        calls.push({ file, args });
        process.kill(Number(args[1]), 'SIGKILL');
        cb(null);
      },
    });
    const pending = spawn(process.execPath, child.args, { env: process.env, timeoutMs: 60_000, signal: controller.signal });
    await waitFor(child.ready, 10_000);
    const pid = child.pid()!;
    controller.abort();
    const res = await pending;
    expect(res.aborted).toBe(true);
    expect(calls).toEqual([{ file: 'taskkill', args: ['/PID', String(pid), '/T', '/F'] }]);
    expect(isAlive(pid)).toBe(false);
  });
});
