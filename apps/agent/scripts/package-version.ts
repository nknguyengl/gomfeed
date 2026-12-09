#!/usr/bin/env node
// Builds the content of `versions/<v>/` for a release: the bundled agent, the bundled command host with
// playwright-core next to it in node_modules/, the browser commands, the official Node binary, and the license texts of all of
// them (LICENSE, NOTICE, THIRD_PARTY_LICENSES.txt). CI calls `js` once and `platform` per platform; the manifest is signed later
// by release-manifest.ts.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { AgentVersion } from '@gomfeed/contracts/agent';
import { MANIFEST_FILE, RELEASE_PLATFORMS, buildManifest, checkReleaseUrl, parsePublicKeys, PUBLIC_KEYS_FILE, type ReleasePlatform } from '../src/integrity.ts';
import { systemTar } from '../src/self-update.ts';
import { bundledPackageDirs, crateComponents, licenseTexts, npmComponent, ownLicenseDir, renderLicenses, type Component } from './third-party-licenses.ts';

const AGENT_DIR = resolve(import.meta.dirname, '..');
const REPO_DIR = resolve(AGENT_DIR, '..', '..');
const COMMANDS_DIR = join(REPO_DIR, 'packages', 'browser-commands');
const COMMANDS_OUT = 'browser-commands';
const PLAYWRIGHT = 'playwright-core';
/** The OpenCLI release the adapted command code was taken from. */
const OPENCLI_ORIGIN = { name: '@jackwener/opencli', version: '2.0.3' };
const DEFAULT_NODE_DIST = 'https://nodejs.org/dist/';
const DEFAULT_NODE_VERSION_FILE = join(REPO_DIR, 'packaging', 'agent', 'node-version.txt');
const LAUNCHER_MANIFEST = join(REPO_DIR, 'apps', 'agent-launcher', 'Cargo.toml');
export const LICENSES_FILE = 'THIRD_PARTY_LICENSES.txt';

const USAGE = `usage: node apps/agent/scripts/package-version.ts <command>

  js --out <dir> [--release-url <url>] [--default-url <url>] [--keys <file>] [--node-version-file <file>] [--node-dist <url>]
        agent.mjs (bundled, with the pinned keys and release URL built in), command-host.mjs (bundled, with
        node_modules/playwright-core beside it), the browser commands, and the license texts (needs cargo, to list the launcher's crates); the release URL defaults to
        $AGENT_RELEASE_BASE_URL, the default URL (what gomfeed login uses without --url) to $GOMFEED_DEFAULT_URL, the keys to apps/agent/release/manifest-public-keys.txt, the Node version
        file to packaging/agent/node-version.txt
  platform --js <dir> --platform <p> --node-version-file <file> --out <versions/v> [--version <v>] [--node-dist <url>]
        the version tree: the js output plus the official Node binary checked against SHASUMS256.txt,
        then manifest.json; the version defaults to the name of --out

  platforms: ${RELEASE_PLATFORMS.join(', ')}`;

class UsageError extends Error {}

const need = (value: string | undefined, flag: string): string => {
  if (!value) throw new UsageError(`${flag} is required`);
  return value;
};

const readNodeVersion = (file: string): string => {
  const v = readFileSync(resolve(file), 'utf8').trim();
  if (!/^\d+\.\d+\.\d+$/.test(v)) throw new Error(`the Node version file must hold one exact version, got "${v}"`);
  return v;
};

const readJson = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;

/** Fails unless `dir` is absent or empty, so a build never mixes with an older one. */
function freshDir(dir: string): void {
  if (existsSync(dir) && readdirSync(dir).length > 0) throw new Error(`${dir} is not empty`);
  mkdirSync(dir, { recursive: true });
}

// --- js ------------------------------------------------------------------------------------------

export interface BundleOptions {
  /** Content of the pinned key file to build in (one hex key per line, comments allowed). */
  keys: string;
  /** Base URL of the release source, or '' for a build without self-update. */
  releaseUrl: string;
  /** The Gomfeed web address `gomfeed login` uses without `--url`, or '' to require `--url`. */
  defaultUrl?: string;
}

/**
 * Bundles src/main.ts into `<outDir>/agent.mjs`. Also returns the npm package directories the bundle took
 * code from, for their licenses.
 */
export async function bundleAgent(outDir: string, opts: BundleOptions): Promise<{ file: string; packageDirs: string[] }> {
  parsePublicKeys(opts.keys); // a malformed key file fails the build, not the installed agent
  if (opts.releaseUrl) checkReleaseUrl(opts.releaseUrl);
  const outfile = join(outDir, 'agent.mjs');
  const result = await build({
    entryPoints: [join(AGENT_DIR, 'src', 'main.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node26',
    define: {
      __GOMFEED_RELEASE_KEYS__: JSON.stringify(opts.keys),
      __GOMFEED_RELEASE_URL__: JSON.stringify(opts.releaseUrl),
      __GOMFEED_DEFAULT_URL__: JSON.stringify(opts.defaultUrl ?? ''),
    },
    // Bundled CommonJS dependencies may still call require() for Node built-ins.
    banner: { js: "import { createRequire as __agentCreateRequire } from 'node:module'; const require = __agentCreateRequire(import.meta.url);" },
    legalComments: 'none',
    logLevel: 'warning',
    metafile: true,
  });
  return { file: outfile, packageDirs: bundledPackageDirs(Object.keys(result.metafile.inputs), process.cwd()) };
}

/**
 * Bundles src/browser/command-host.ts into `<outDir>/command-host.mjs`: the program the agent spawns for each
 * job. playwright-core stays external (it reads its own package.json and lib/ at run time, so it does not
 * survive bundling) and is copied whole by copyPlaywright; the browser commands are loaded from the path
 * the agent passes. Returns the npm package directories the bundle took code from, for their licenses.
 */
export async function bundleHost(outDir: string): Promise<{ file: string; packageDirs: string[] }> {
  const outfile = join(outDir, 'command-host.mjs');
  const result = await build({
    entryPoints: [join(AGENT_DIR, 'src', 'browser', 'command-host.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node26',
    external: [PLAYWRIGHT],
    legalComments: 'none',
    logLevel: 'warning',
    metafile: true,
  });
  return { file: outfile, packageDirs: bundledPackageDirs(Object.keys(result.metafile.inputs), process.cwd()) };
}

/**
 * Copies the installed playwright-core into `<outDir>/node_modules/playwright-core`, where the host's import
 * finds it, after checking it is the version apps/agent/package.json pins. It has no dependencies and ships
 * JavaScript only (no browser, no native module); its TypeScript declarations are left out.
 */
export function copyPlaywright(outDir: string, pinned: string): string {
  const src = dirname(createRequire(join(AGENT_DIR, 'package.json')).resolve(`${PLAYWRIGHT}/package.json`));
  const pkg = readJson(join(src, 'package.json'));
  if (pkg.version !== pinned) throw new Error(`${PLAYWRIGHT} ${String(pkg.version)} is installed but apps/agent/package.json pins ${pinned}`);
  if (Object.keys({ ...(pkg.dependencies as object | undefined), ...(pkg.optionalDependencies as object | undefined) }).length > 0) {
    throw new Error(`${PLAYWRIGHT} ${pinned} has dependencies now; copy them too before shipping it`);
  }
  const target = join(outDir, 'node_modules', PLAYWRIGHT);
  cpSync(src, target, { recursive: true, dereference: true, filter: (f) => !f.endsWith('.d.ts') && !relative(src, f).split(/[\\/]/).includes('types') });
  return target;
}

/** The browser commands' top-level files, as the host imports them, with their license and NOTICE. */
function copyCommands(target: string): void {
  if (!existsSync(join(COMMANDS_DIR, 'index.js'))) throw new Error(`no browser commands at ${COMMANDS_DIR}`);
  mkdirSync(target, { recursive: true });
  for (const e of readdirSync(COMMANDS_DIR, { withFileTypes: true })) {
    if (!e.isFile() || e.name === 'vitest.config.mjs' || e.name === 'package-lock.json') continue;
    copyFileSync(join(COMMANDS_DIR, e.name), join(target, e.name));
  }
}

/** Fails on any symlink: the manifest only describes regular files, and the launcher refuses links. */
function assertNoSymlinks(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const abs = join(entry.parentPath, entry.name);
    if (lstatSync(abs).isSymbolicLink()) throw new Error(`symlink in the build: ${relative(dir, abs)}`);
  }
}

async function commandJs(values: Values): Promise<void> {
  const out = resolve(need(values.out, '--out'));
  const releaseUrl = (values['release-url'] ?? process.env.AGENT_RELEASE_BASE_URL ?? '').trim();
  const defaultUrl = (values['default-url'] ?? process.env.GOMFEED_DEFAULT_URL ?? '').trim();
  if (defaultUrl && !/^https:\/\//.test(defaultUrl)) throw new UsageError(`--default-url must be https: ${defaultUrl}`);
  const keys = readFileSync(values.keys ? resolve(values.keys) : PUBLIC_KEYS_FILE, 'utf8');
  if (parsePublicKeys(keys).length === 0) console.warn('package-version: no public key is pinned; this build will refuse every release, including itself, and the launcher will not start it');
  if (!releaseUrl) console.warn('package-version: no release URL; this build will not update itself');
  const agentPkg = readJson(join(AGENT_DIR, 'package.json'));
  const version = AgentVersion.parse(agentPkg.version);
  const nodeVersion = readNodeVersion(values['node-version-file'] ?? DEFAULT_NODE_VERSION_FILE);

  freshDir(out);
  const bundle = await bundleAgent(out, { keys, releaseUrl, defaultUrl });
  const components: Component[] = bundle.packageDirs.map((dir) => npmComponent('npm packages bundled into agent.mjs', dir));

  const host = await bundleHost(out);
  for (const dir of host.packageDirs) {
    if (!bundle.packageDirs.includes(dir)) components.push(npmComponent('npm packages bundled into command-host.mjs', dir));
  }
  const pinned = (agentPkg.dependencies as Record<string, string>)[PLAYWRIGHT];
  if (!pinned) throw new Error(`apps/agent/package.json does not depend on ${PLAYWRIGHT}`);
  components.push(npmComponent('npm packages copied as they are, in node_modules/', copyPlaywright(out, pinned)));
  copyCommands(join(out, COMMANDS_OUT));
  // Parts of the X and Reddit commands are adapted from OpenCLI (Apache-2.0); its license and our NOTICE ship in the folder too.
  components.push({ group: `Code adapted into ${COMMANDS_OUT}/`, name: OPENCLI_ORIGIN.name, version: OPENCLI_ORIGIN.version, license: 'Apache-2.0', texts: licenseTexts(COMMANDS_DIR, 'the browser commands') });
  components.push(...crateComponents(LAUNCHER_MANIFEST));
  components.push({ group: 'Node.js runtime', name: 'node', version: nodeVersion, license: 'MIT', texts: [{ file: 'LICENSE', text: await nodeLicense({ nodeVersion, dist: values['node-dist'] }) }] });
  writeFileSync(join(out, LICENSES_FILE), renderLicenses(`Third-party licenses of Gomfeed agent ${version}`, components));
  const own = ownLicenseDir(REPO_DIR);
  for (const f of ['LICENSE', 'NOTICE']) copyFileSync(join(own, f), join(out, f));
  assertNoSymlinks(out);
  console.log(`${out}: agent.mjs, command-host.mjs, ${PLAYWRIGHT} ${pinned}, the browser commands and the licenses of ${components.length} components`);
  console.log(version);
}

// --- platform ------------------------------------------------------------------------------------

/** What to download for a platform, and the name SHASUMS256.txt lists it under. */
export function nodeArtifact(nodeVersion: string, platform: ReleasePlatform): { file: string; binary: string; inArchive: string | null } {
  if (platform === 'win32-x64') return { file: 'win-x64/node.exe', binary: 'node.exe', inArchive: null };
  const name = `node-v${nodeVersion}-${platform}`;
  return { file: `${name}.tar.gz`, binary: 'node', inArchive: `${name}/bin/node` };
}

async function download(url: string, file: string): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`GET ${url}: HTTP ${res.status}`);
  const hash = createHash('sha256');
  const body = res.body;
  async function* hashed() {
    for await (const chunk of body) {
      hash.update(chunk);
      yield chunk;
    }
  }
  await pipeline(hashed, createWriteStream(file));
  return hash.digest('hex');
}

/** Downloads `file` of a Node release into `work/download`, refusing anything SHASUMS256.txt does not list. */
async function downloadListed(opts: { nodeVersion: string; dist?: string }, file: string, work: string): Promise<string> {
  const base = new URL(`v${opts.nodeVersion}/`, (opts.dist ?? DEFAULT_NODE_DIST).replace(/\/?$/, '/'));
  const sumsRes = await fetch(new URL('SHASUMS256.txt', base), { signal: AbortSignal.timeout(60_000) });
  if (!sumsRes.ok) throw new Error(`GET ${new URL('SHASUMS256.txt', base).href}: HTTP ${sumsRes.status}`);
  const line = (await sumsRes.text()).split('\n').find((l) => l.trim().split(/\s+/)[1] === file);
  const expected = line?.trim().split(/\s+/)[0]?.toLowerCase();
  if (!expected || !/^[0-9a-f]{64}$/.test(expected)) throw new Error(`SHASUMS256.txt lists no ${file}`);
  const downloaded = join(work, 'download');
  const actual = await download(new URL(file, base).href, downloaded);
  if (actual !== expected) throw new Error(`${file}: sha256 ${actual} does not match SHASUMS256.txt (${expected})`);
  return downloaded;
}

/** Takes one regular file out of a .tar.gz into `work`. */
function extractMember(archive: string, member: string, work: string): string {
  const r = spawnSync(systemTar(), ['-xzf', archive, '-C', work, member], { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`cannot extract ${member}: ${r.stderr.trim()}`);
  const file = join(work, ...member.split('/'));
  if (!lstatSync(file).isFile()) throw new Error(`${member} is not a regular file`);
  return file;
}

/**
 * The LICENSE of a Node release, which covers Node and the components bundled inside it. Taken from the
 * official linux-x64 tarball, checked against SHASUMS256.txt: the text is the same for every platform.
 */
export async function nodeLicense(opts: { nodeVersion: string; dist?: string }): Promise<string> {
  const name = `node-v${opts.nodeVersion}-linux-x64`;
  const work = mkdtempSync(join(tmpdir(), 'agent-node-license-'));
  try {
    const archive = await downloadListed(opts, `${name}.tar.gz`, work);
    return readFileSync(extractMember(archive, `${name}/LICENSE`, work), 'utf8').replace(/\r\n/g, '\n').trimEnd();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Downloads the official Node binary for `platform` into `targetDir`, refusing anything SHASUMS256.txt does not list. */
export async function fetchNode(opts: { nodeVersion: string; platform: ReleasePlatform; targetDir: string; dist?: string }): Promise<string> {
  const artifact = nodeArtifact(opts.nodeVersion, opts.platform);
  const work = mkdtempSync(join(tmpdir(), 'agent-node-'));
  try {
    const downloaded = await downloadListed(opts, artifact.file, work);
    const binary = artifact.inArchive ? extractMember(downloaded, artifact.inArchive, work) : downloaded;
    const target = join(opts.targetDir, artifact.binary);
    mkdirSync(opts.targetDir, { recursive: true });
    copyFileSync(binary, target);
    chmodSync(target, 0o755);
    return target;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function commandPlatform(values: Values): Promise<void> {
  const js = resolve(need(values.js, '--js'));
  const out = resolve(need(values.out, '--out'));
  const p = need(values.platform, '--platform');
  if (!(RELEASE_PLATFORMS as readonly string[]).includes(p)) throw new UsageError(`unknown platform ${p}`);
  const platform = p as ReleasePlatform;
  const nodeVersion = readNodeVersion(need(values['node-version-file'], '--node-version-file'));
  const version = AgentVersion.parse(values.version ?? out.split(/[\\/]/).at(-1));
  if (!existsSync(join(js, 'agent.mjs'))) throw new Error(`${js} has no agent.mjs; run the js command first`);

  freshDir(out);
  const staging = `${out}.partial`;
  rmSync(staging, { recursive: true, force: true });
  try {
    cpSync(js, staging, { recursive: true, verbatimSymlinks: true });
    await fetchNode({ nodeVersion, platform, targetDir: staging, dist: values['node-dist'] });
    assertNoSymlinks(staging);
    writeFileSync(join(staging, MANIFEST_FILE), buildManifest(staging, { version, platform }));
    rmSync(out, { recursive: true, force: true });
    renameSync(staging, out);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  console.log(`${out}: agent ${version} for ${platform} with Node ${nodeVersion}; manifest.json written, not signed`);
}

// --- entry ---------------------------------------------------------------------------------------

const OPTIONS = {
  out: { type: 'string' },
  js: { type: 'string' },
  platform: { type: 'string' },
  version: { type: 'string' },
  keys: { type: 'string' },
  'release-url': { type: 'string' },
  'default-url': { type: 'string' },
  'node-version-file': { type: 'string' },
  'node-dist': { type: 'string' },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; strict: true }>>['values'];

async function run(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  let values: Values;
  try {
    values = parseArgs({ args: rest, options: OPTIONS, strict: true, allowPositionals: false }).values;
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
  if (command === 'js') return commandJs(values);
  if (command === 'platform') return commandPlatform(values);
  throw new UsageError(command ? `unknown command ${command}` : 'a command is required');
}

if (import.meta.main) {
  try {
    await run(process.argv.slice(2));
  } catch (err) {
    console.error(`package-version: ${err instanceof Error ? err.message : String(err)}`);
    if (err instanceof UsageError) console.error(USAGE);
    process.exitCode = err instanceof UsageError ? 2 : 1;
  }
}
