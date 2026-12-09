import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { findChrome } from '../src/browser/chrome.ts';
import { parseArgv, prepareArgs, runHost, toFailure, type CommandDef, type HostDeps } from '../src/browser/command-host.ts';
import { HostError } from '../src/browser/host-error.ts';
import type { CommandPage } from '../src/browser/page-driver.ts';
import { tempDir } from './helpers.ts';

/** Errors shaped like the commands package's (code, exitCode, hint). */
class CliError extends Error {
  code: string;
  hint?: string;
  exitCode: number;
  constructor(code: string, message: string, hint: string | undefined, exitCode: number) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.exitCode = exitCode;
  }
}

describe('parseArgv', () => {
  it('splits host options, command options and positionals', () => {
    expect(parseArgv(['--profile=Work 1', 'twitter', 'reply', '--limit=5', '-f', 'json', '--', '--starts-with-dash', 'text'])).toEqual({
      site: 'twitter',
      command: 'reply',
      profile: 'Work 1',
      options: { limit: '5' },
      positionals: ['--starts-with-dash', 'text'],
    });
    expect(parseArgv(['facebook', 'group-feed', '--group', '123', '--profile', 'Default'])).toMatchObject({ profile: 'Default', options: { group: '123' } });
  });

  it('refuses a missing profile, a missing command and other output formats', () => {
    expect(() => parseArgv(['facebook', 'group-feed'])).toThrow(/--profile is required/);
    expect(() => parseArgv(['--profile=a', 'facebook'])).toThrow(/expected/);
    expect(() => parseArgv(['--profile=a', 'facebook', 'group-feed', '-f', 'table'])).toThrow(/only -f json/);
    expect(() => parseArgv(['--profile=a', 'facebook', 'group-feed', '-x'])).toThrow(/unknown option/);
  });
});

describe('prepareArgs', () => {
  const defs = [
    { name: 'url', positional: true, required: true },
    { name: 'text', positional: true },
    { name: 'limit', type: 'int', default: 10 },
    { name: 'execute', type: 'boolean', default: false },
    { name: 'type', type: 'string', choices: ['for-you', 'following'] },
  ];

  it('coerces numbers and booleans, maps positionals in order and fills defaults', () => {
    expect(prepareArgs(defs, { limit: '25', execute: 'true' }, ['https://x.com/a/status/1', 'hi'])).toEqual({ url: 'https://x.com/a/status/1', text: 'hi', limit: 25, execute: true });
    expect(prepareArgs(defs, {}, ['u'])).toEqual({ url: 'u', limit: 10, execute: false });
  });

  it('refuses bad input: missing required, bad numbers, bad booleans, other choices, unknown options', () => {
    expect(() => prepareArgs(defs, {}, [])).toThrow(/"url" is required/);
    expect(() => prepareArgs(defs, { limit: '2.5' }, ['u'])).toThrow(/valid integer/);
    expect(() => prepareArgs(defs, { execute: 'yes' }, ['u'])).toThrow(/boolean/);
    expect(() => prepareArgs(defs, { type: 'latest' }, ['u'])).toThrow(/one of/);
    expect(() => prepareArgs(defs, { group: '1' }, ['u'])).toThrow(/unknown option --group/);
    expect(() => prepareArgs(defs, {}, ['u', 't', 'extra'])).toThrow(/at most 2 positional/);
  });
});

describe('toFailure', () => {
  it('keeps the code, hint and exit status of a command error, SC_ codes included', () => {
    expect(toFailure(new CliError('SC_NEED_LOGIN', 'log in', 'open the profile', 77))).toEqual({
      envelope: { ok: false, error: { code: 'SC_NEED_LOGIN', message: 'log in', hint: 'open the profile', exitCode: 77 } },
      exitCode: 77,
    });
    expect(toFailure(new CliError('EMPTY_RESULT', 'none', undefined, 66)).exitCode).toBe(66);
    expect(toFailure(new HostError('NEED_SETUP', 'no chrome', 78)).envelope).toMatchObject({ error: { code: 'SC_NEED_SETUP', exitCode: 78 } });
  });

  it('maps a Playwright timeout to retry-later and anything else to 1', () => {
    const timeout = Object.assign(new Error('page.goto: Timeout 30000ms exceeded'), { name: 'TimeoutError' });
    expect(toFailure(timeout)).toMatchObject({ exitCode: 75, envelope: { error: { code: 'TIMEOUT' } } });
    // A Node system error has a string code but no exit status: never passed through as the code.
    expect(toFailure(Object.assign(new Error('nope'), { code: 'ENOENT' }))).toMatchObject({ exitCode: 1, envelope: { error: { code: 'UNKNOWN', message: 'nope' } } });
  });
});

describe('runHost', () => {
  const page = { getCurrentUrl: async () => 'about:blank' } as unknown as CommandPage;
  const deps = (commands: CommandDef[], log: string[] = []): HostDeps => ({
    loadCommands: async () => commands,
    openPage: async (profile) => {
      log.push(`open ${profile}`);
      return { page, end: async () => void log.push('end') };
    },
  });

  it('runs the command with a page and its arguments, then ends the session', async () => {
    const log: string[] = [];
    const cmd: CommandDef = { site: 'facebook', name: 'group-feed', access: 'read', args: [{ name: 'group', required: true }, { name: 'limit', type: 'int', default: 10 }], func: async (p, kw) => [{ kw, same: p === page }] };
    const res = await runHost(['--profile=Work 1', 'facebook', 'group-feed', '--group=42', '-f', 'json'], deps([cmd], log));
    expect(res).toEqual({ exitCode: 0, envelope: { ok: true, data: [{ kw: { group: '42', limit: 10 }, same: true }] } });
    expect(log).toEqual(['open Work 1', 'end']);
  });

  it('opens the command\'s start page first, and reports a failure to reach it as the command\'s', async () => {
    const visits: string[] = [];
    const nav = (fail: boolean) => ({
      loadCommands: async () => [{ site: 'reddit', name: 'home-feed', access: 'read', navigateBefore: 'https://www.reddit.com', func: async () => visits.slice() } as CommandDef],
      openPage: async () => ({
        page: { goto: async (url: string) => {
          if (fail) throw new Error('net::ERR_NAME_NOT_RESOLVED');
          visits.push(url);
        } } as unknown as CommandPage,
        end: async () => {},
      }),
    });
    expect((await runHost(['--profile=a', 'reddit', 'home-feed'], nav(false))).envelope).toEqual({ ok: true, data: ['https://www.reddit.com'] });
    expect(await runHost(['--profile=a', 'reddit', 'home-feed'], nav(true))).toMatchObject({
      exitCode: 1,
      envelope: { error: { code: 'COMMAND_EXEC', message: 'Pre-navigation to https://www.reddit.com failed: net::ERR_NAME_NOT_RESOLVED' } },
    });
  });

  it('ends the session when the command throws, and reports its error', async () => {
    const log: string[] = [];
    const cmd: CommandDef = { site: 'reddit', name: 'whoami', access: 'read', func: async () => {
      throw new CliError('AUTH_REQUIRED', 'Not logged in to reddit.com', undefined, 77);
    } };
    const res = await runHost(['--profile=a', 'reddit', 'whoami'], deps([cmd], log));
    expect(res.exitCode).toBe(77);
    expect(res.envelope).toMatchObject({ ok: false, error: { code: 'AUTH_REQUIRED' } });
    expect(log).toEqual(['open a', 'end']);
  });

  it('never opens Chrome for an unknown command or bad arguments', async () => {
    const log: string[] = [];
    const cmd: CommandDef = { site: 'facebook', name: 'group-feed', access: 'read', args: [{ name: 'group', required: true }], func: async () => [] };
    expect((await runHost(['--profile=a', 'facebook', 'nope'], deps([cmd], log))).envelope).toMatchObject({ error: { code: 'SC_NEED_SETUP', exitCode: 78 } });
    expect((await runHost(['--profile=a', 'facebook', 'group-feed'], deps([cmd], log))).envelope).toMatchObject({ error: { code: 'SC_BAD_INPUT' } });
    expect(log).toEqual([]);
  });
});

const chromePath = findChrome({ platform: process.platform, env: process.env, home: homedir() });
const HOST = fileURLToPath(new URL('../src/browser/command-host.ts', import.meta.url));
const DEMO = fileURLToPath(new URL('./fixtures/host/demo-commands.js', import.meta.url));

// The host starts Chrome with a window, as members see it, so a Linux machine with no display (CI) cannot run it.
const noDisplay = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;

describe.skipIf(!chromePath || noDisplay)('command host process on a real Chrome', () => {
  it('starts the profile\'s Chrome, runs the command in a tab, prints the envelope and closes the Chrome it started', async () => {
    const { dir, cleanup } = tempDir();
    try {
      const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
        const child = execFile(
          process.execPath,
          [HOST, '--profile=host-test', 'demo', 'echo', '-f', 'json', '--', '-dash text'],
          { env: { ...process.env, GOMFEED_BROWSERS_DIR: dir, GOMFEED_COMMANDS_ENTRY: DEMO }, timeout: 60_000 },
          (_err, stdout, stderr) => resolve({ code: child.exitCode, stdout, stderr }),
        );
      });
      expect(out.code, `${out.stdout}\n${out.stderr}`).toBe(0);
      expect(JSON.parse(out.stdout)).toEqual({ ok: true, data: [{ text: '-dash text', title: 'demo' }] });
      expect(existsSync(join(dir, 'host-test', 'Local State'))).toBe(true);
      expect(existsSync(join(dir, 'host-test.lock'))).toBe(false);
      expect(existsSync(join(dir, 'host-test.job-chrome'))).toBe(false);
    } finally {
      // Chrome may still be writing its last files for a moment after it closed.
      await new Promise((r) => setTimeout(r, 500));
      cleanup();
    }
  }, 60_000);
});
