// Child-process entry that runs one browser command:
//   node command-host.ts --profile=<name> <site> <command> [--k=v ...] [-f json] [-- positional ...]
// It opens the profile's Chrome (attaching to a window already open), gives the command a fresh tab and
// prints one JSON envelope: `{ok:true,data}` or `{ok:false,error:{code,message,hint,exitCode}}`, ending
// with the error's exit status (66 no rows, 75 retry later, 77 login, 78 setup, 1 anything else).
import type { ChildProcess } from 'node:child_process';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { resolvePaths } from '../paths.ts';
import { findChrome, openSession } from './chrome.ts';
import { EXIT, HostError } from './host-error.ts';
import { createPageDriver, type CommandPage } from './page-driver.ts';

export interface ArgDef {
  name: string;
  type?: string;
  required?: boolean;
  positional?: boolean;
  default?: unknown;
  choices?: readonly unknown[];
  help?: string;
}

export interface CommandDef {
  site: string;
  name: string;
  access: 'read' | 'write';
  args?: readonly ArgDef[];
  /** A page to open before the command runs (the site's home page for cookie commands), or false for none. */
  navigateBefore?: string | boolean;
  func(page: CommandPage, kwargs: Record<string, unknown>): Promise<unknown>;
}

export interface ParsedArgv {
  site: string;
  command: string;
  profile: string;
  options: Record<string, string>;
  positionals: string[];
}

const badInput = (message: string) => new HostError('BAD_INPUT', message, EXIT.GENERIC);

/** Host options are `--profile` and `-f/--format json`; every other `--name[=value]` is the command's. */
export function parseArgv(argv: readonly string[]): ParsedArgv {
  const options: Record<string, string> = {};
  const words: string[] = [];
  let profile: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '--') {
      words.push(...argv.slice(i + 1));
      break;
    }
    if (token === '-f' || token === '--format' || token.startsWith('--format=')) {
      const value = token.includes('=') ? token.slice(token.indexOf('=') + 1) : argv[++i];
      if (value !== 'json') throw badInput(`only -f json is supported, got ${JSON.stringify(value ?? '')}`);
      continue;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
      let value: string;
      if (eq !== -1) value = token.slice(eq + 1);
      else if (i + 1 < argv.length && !argv[i + 1]!.startsWith('--')) value = argv[++i]!;
      else value = 'true';
      if (!name) throw badInput(`malformed option ${JSON.stringify(token)}`);
      if (name === 'profile') profile = value;
      else options[name] = value;
      continue;
    }
    if (token.startsWith('-') && token.length > 1) throw badInput(`unknown option ${JSON.stringify(token)}`);
    words.push(token);
  }
  const [site, command, ...positionals] = words;
  if (!site || !command) throw badInput('expected: --profile=<name> <site> <command> [--k=v ...] [-- positional ...]');
  if (!profile?.trim()) throw badInput('--profile is required');
  return { site, command, profile: profile.trim(), options, positionals };
}

/** The command's arguments from options and positionals: required ones checked, numbers and booleans coerced, defaults filled. */
export function prepareArgs(defs: readonly ArgDef[], options: Record<string, string>, positionals: readonly string[]): Record<string, unknown> {
  const kwargs: Record<string, unknown> = {};
  const known = new Set(defs.filter((d) => !d.positional).map((d) => d.name));
  for (const name of Object.keys(options)) if (!known.has(name)) throw badInput(`unknown option --${name}`);
  const positionalDefs = defs.filter((d) => d.positional);
  if (positionals.length > positionalDefs.length) throw badInput(`expected at most ${positionalDefs.length} positional arguments, got ${positionals.length}`);
  positionalDefs.forEach((d, i) => {
    if (positionals[i] !== undefined) kwargs[d.name] = positionals[i];
  });
  for (const d of defs) if (!d.positional && options[d.name] !== undefined) kwargs[d.name] = options[d.name];
  for (const d of defs) {
    const value = kwargs[d.name];
    if (value === undefined || value === '') {
      if (d.required) throw badInput(`Argument "${d.name}" is required.`);
      if (value === undefined && d.default !== undefined) kwargs[d.name] = d.default;
      continue;
    }
    if (d.type === 'int' || d.type === 'number') {
      const n = Number(value);
      if (!Number.isFinite(n) || (d.type === 'int' && !Number.isInteger(n))) throw badInput(`Argument "${d.name}" must be a valid ${d.type === 'int' ? 'integer' : 'number'}. Received: "${value}"`);
      kwargs[d.name] = n;
    } else if (d.type === 'boolean' || d.type === 'bool') {
      const lower = String(value).toLowerCase();
      if (lower === 'true' || lower === '1') kwargs[d.name] = true;
      else if (lower === 'false' || lower === '0') kwargs[d.name] = false;
      else throw badInput(`Argument "${d.name}" must be a boolean (true/false). Received: "${value}"`);
    }
    if (d.choices?.length && !d.choices.map(String).includes(String(kwargs[d.name]))) {
      throw badInput(`Argument "${d.name}" must be one of: ${d.choices.join(', ')}. Received: "${kwargs[d.name]}"`);
    }
  }
  return kwargs;
}

export type Envelope = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string; hint?: string; exitCode: number } };

/**
 * What a thrown value becomes. The commands' errors carry `code`, `exitCode` and maybe `hint` (their
 * `SC_<ErrorCode>` codes pass through unchanged); a Playwright timeout is a retry-later; anything else is 1.
 */
export function toFailure(err: unknown): { envelope: Envelope; exitCode: number } {
  const e = err as { code?: unknown; message?: unknown; hint?: unknown; exitCode?: unknown; name?: unknown } | null;
  const message = err instanceof Error ? err.message : String(err);
  let code = 'UNKNOWN';
  let exitCode: number = EXIT.GENERIC;
  let hint: string | undefined;
  if (e && typeof e === 'object' && typeof e.code === 'string' && typeof e.exitCode === 'number') {
    code = e.code;
    exitCode = e.exitCode;
    hint = typeof e.hint === 'string' && e.hint ? e.hint : undefined;
  } else if (e && typeof e === 'object' && e.name === 'TimeoutError') {
    code = 'TIMEOUT';
    exitCode = EXIT.TEMPFAIL;
  }
  return { envelope: { ok: false, error: { code, message, ...(hint ? { hint } : {}), exitCode } }, exitCode };
}

/** Opens the command's start page; a failure is the command's (exit 1). */
async function preNavigate(page: CommandPage, url: string): Promise<void> {
  try {
    await page.goto(url);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw Object.assign(new Error(`Pre-navigation to ${url} failed: ${reason}`, { cause: err }), { code: 'COMMAND_EXEC', exitCode: EXIT.GENERIC });
  }
}

export interface HostDeps {
  loadCommands(): Promise<readonly CommandDef[]>;
  /** Opens a tab in the profile's Chrome; `end` closes the tab and lets go of (or closes) Chrome. */
  openPage(profile: string): Promise<{ page: CommandPage; end(): Promise<void> }>;
}

export async function runHost(argv: readonly string[], deps: HostDeps): Promise<{ envelope: Envelope; exitCode: number }> {
  let end: (() => Promise<void>) | undefined;
  try {
    const parsed = parseArgv(argv);
    const commands = await deps.loadCommands();
    const def = commands.find((c) => c.site === parsed.site && c.name === parsed.command);
    if (!def) throw new HostError('NEED_SETUP', `no command ${parsed.site} ${parsed.command} in this agent`, EXIT.CONFIG);
    const kwargs = prepareArgs(def.args ?? [], parsed.options, parsed.positionals);
    const opened = await deps.openPage(parsed.profile);
    end = opened.end;
    if (typeof def.navigateBefore === 'string') await preNavigate(opened.page, def.navigateBefore);
    const data = await def.func(opened.page, kwargs);
    return { envelope: { ok: true, data: data ?? null }, exitCode: 0 };
  } catch (err) {
    return toFailure(err);
  } finally {
    // Bounded: a Chrome that hangs while closing must not turn a finished command into a timeout.
    if (end) await Promise.race([end().catch(() => {}), new Promise((r) => setTimeout(r, TEARDOWN_MS).unref())]);
  }
}

/** Longest the host waits for the tab and Chrome to close after a command (each call to Chrome is limited too). */
export const TEARDOWN_MS = 12_000;

/** Commands module: the `browser-commands` package entry, which exports every registered command. */
async function loadCommandsFrom(entry: string): Promise<readonly CommandDef[]> {
  const mod = (await import(pathToFileURL(entry).href)) as { commands?: unknown };
  if (!Array.isArray(mod.commands)) throw new HostError('NEED_SETUP', `${entry} does not export a commands list`, EXIT.CONFIG);
  return mod.commands as CommandDef[];
}

export interface StopHooks {
  /** The Chrome being started, before the session exists: a stop during the start ends it. */
  onSpawn?: (child: ChildProcess) => void;
  /** Closes the tab and lets go of (or closes) Chrome: what a stop runs once the session exists. */
  onSession?: (end: () => Promise<void>) => void;
}

/** Real dependencies: Chrome from this machine, the browsers directory and commands entry from the env or the agent's paths. */
export function defaultDeps(env: NodeJS.ProcessEnv = process.env, hooks: StopHooks = {}): HostDeps {
  const paths = resolvePaths();
  const browsersDir = env.GOMFEED_BROWSERS_DIR?.trim() || paths.browsersDir;
  const entry = env.GOMFEED_COMMANDS_ENTRY?.trim() || paths.commandsEntry;
  return {
    loadCommands: () => loadCommandsFrom(entry),
    async openPage(profile) {
      const session = await openSession<Browser>({
        browsersDir,
        profile,
        chromePath: findChrome({ platform: process.platform, env, home: homedir() }),
        connect: (endpoint) => chromium.connectOverCDP(endpoint),
        onSpawn: hooks.onSpawn,
      });
      let tab: Page | undefined;
      const end = async () => {
        await tab?.close().catch(() => {});
        await session.end();
      };
      hooks.onSession?.(end);
      try {
        const context = session.browser.contexts()[0] ?? (await session.browser.newContext());
        tab = await context.newPage();
        return { page: createPageDriver(tab), end };
      } catch (err) {
        await session.end();
        throw err;
      }
    },
  };
}

async function main(): Promise<void> {
  let endSession: (() => Promise<void>) | undefined;
  let starting: ChildProcess | undefined;
  // Stopped by the agent (timeout, shutdown): close the tab, and a Chrome this run started, before going.
  // A Chrome still starting is stopped; its job marker stays, so the next run closes it if it outlives this.
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.once(sig, () => {
      if (!endSession && starting?.exitCode === null) starting.kill();
      void (endSession?.() ?? Promise.resolve()).finally(() => process.exit(130));
    });
  }
  const hooks: StopHooks = { onSpawn: (c) => (starting = c), onSession: (end) => (endSession = end) };
  const { envelope, exitCode } = await runHost(process.argv.slice(2), defaultDeps(process.env, hooks));
  process.stdout.write(`${JSON.stringify(envelope)}\n`, () => process.exit(exitCode));
}

if (import.meta.main) await main();
