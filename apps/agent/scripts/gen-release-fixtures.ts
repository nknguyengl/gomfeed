#!/usr/bin/env node
// Regenerates test/fixtures/release: the vectors and constants the agent (vitest) and the launcher
// (cargo test) both check, and sample signed version trees. The trees are signed with a throwaway key
// made on every run; only its public key is written. Run: node apps/agent/scripts/gen-release-fixtures.ts
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { AgentVersion } from '@gomfeed/contracts/agent';
import { INTEGRITY_CODES, MANIFEST_FILE, RELEASE_PLATFORMS, SIGNATURE_FILE, buildManifest, canonicalJson, isSafeRelativePath, publicKeyHex, signDetached } from '../src/integrity.ts';
import { dataDirFor, localDirFor, resolvePaths, updatesDirFor, type PathEnv } from '../src/paths.ts';
import { BOOT_FAILURE_LIMIT, DATA_FILES, EXIT, LAUNCHER_ENV, STARTUP_WINDOW_SECONDS, UPDATE_FILES, type LauncherState } from '../src/release-contract.ts';
import { compareVersions } from '../src/version.ts';

/** Same as the AgentVersion contract; checked against it below so the copy cannot drift. */
const VERSION_PATTERN = '^\\d{1,4}\\.\\d{1,4}\\.\\d{1,6}(-[0-9A-Za-z.-]{1,32})?$';
const ROOT = resolve(import.meta.dirname, '..', 'test', 'fixtures', 'release');

const write = (file: string, content: string | Uint8Array) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};
const json = (file: string, value: unknown) => write(join(ROOT, file), canonicalJson(value));

// --- contract.json -------------------------------------------------------------------------------

const launcherStateExample: LauncherState = {
  schema: 1,
  bad: ['1.2.4'],
  bootFailures: { version: '1.2.4', count: 3 },
  lastRollback: { from: '1.2.4', to: '1.2.3', reason: 'crashed 3 times at startup (last exit 1)', at: '2026-12-01T08:00:00.000Z' },
};

json('contract.json', {
  exitCodes: EXIT,
  updateFiles: UPDATE_FILES,
  dataFiles: DATA_FILES,
  launcherEnv: LAUNCHER_ENV,
  startupWindowSeconds: STARTUP_WINDOW_SECONDS,
  bootFailureLimit: BOOT_FAILURE_LIMIT,
  manifestFiles: { manifest: MANIFEST_FILE, signature: SIGNATURE_FILE },
  platforms: RELEASE_PLATFORMS,
  integrityCodes: INTEGRITY_CODES,
  versionPattern: VERSION_PATTERN,
  pointerFile: 'one version name followed by a newline; readers trim surrounding whitespace',
  rollbackAck: 'the `at` of the acknowledged lastRollback followed by a newline',
  launcherStateExample,
});

// --- paths.json ----------------------------------------------------------------------------------

const pathCases: { name: string; e: Pick<PathEnv, 'env' | 'platform' | 'home'> }[] = [
  { name: 'macOS default', e: { platform: 'darwin', home: '/Users/me', env: {} } },
  { name: 'macOS with GOMFEED_AGENT_HOME', e: { platform: 'darwin', home: '/Users/me', env: { GOMFEED_AGENT_HOME: ' /srv/agent ' } } },
  {
    name: 'Windows with APPDATA and LOCALAPPDATA',
    e: { platform: 'win32', home: 'C:\\Users\\me', env: { APPDATA: 'C:\\Users\\me\\AppData\\Roaming', LOCALAPPDATA: 'D:\\Local' } },
  },
  { name: 'Windows without APPDATA or LOCALAPPDATA', e: { platform: 'win32', home: 'C:\\Users\\me', env: { LOCALAPPDATA: '  ' } } },
  {
    name: 'Windows with GOMFEED_AGENT_HOME',
    e: { platform: 'win32', home: 'C:\\Users\\me', env: { GOMFEED_AGENT_HOME: 'E:\\agent', LOCALAPPDATA: 'D:\\Local' } },
  },
];

const manifestPaths = {
  valid: ['agent.mjs', 'node', 'node.exe', 'command-host.mjs', 'browser-commands/index.js', 'a b/c-d_e.f~g', '.hidden/x'],
  invalid: ['', '/agent.mjs', 'a//b', 'a/./b', 'a/../b', '..', '.', 'a\\b', 'C:/x', 'a:b', 'dir/', 'trail.', 'trail ', 'tab\there', 'caf\u00e9'],
};
for (const p of manifestPaths.valid) if (!isSafeRelativePath(p)) throw new Error(`should be a safe path: ${p}`);
for (const p of manifestPaths.invalid) if (isSafeRelativePath(p)) throw new Error(`should not be a safe path: ${p}`);

json('paths.json', {
  note: 'dataDir, localDir and updatesDir for each environment; Windows separators are backslashes',
  updateDirs: pathCases.map(({ name, e }) => ({
    name,
    platform: e.platform,
    home: e.home,
    env: e.env,
    expect: {
      dataDir: dataDirFor(e),
      localDir: localDirFor(e),
      updatesDir: updatesDirFor(e),
      browsersDir: resolvePaths({ ...e, moduleDir: e.platform === 'win32' ? 'C:\\repo\\apps\\agent\\src' : '/repo/apps/agent/src' }).browsersDir,
    },
  })),
  manifestPaths,
});

// --- version-order.json --------------------------------------------------------------------------

const ordered = ['0.0.1', '0.1.0-alpha', '0.1.0-alpha.1', '0.1.0-alpha.beta', '0.1.0-beta', '0.1.0-beta.2', '0.1.0-beta.11', '0.1.0-rc.1', '0.1.0', '0.1.1', '0.2.0', '1.0.0', '1.2.3', '1.10.0', '10.0.0'];
for (let i = 1; i < ordered.length; i++) {
  if ((compareVersions(ordered[i - 1]!, ordered[i]!) ?? 0) >= 0) throw new Error(`not ascending: ${ordered[i - 1]} ${ordered[i]}`);
}
const unparseable = ['', '1.2', 'v1.2.3', '1.2.3.4', '1.2.3-', '1.2.3+build', 'latest'];
for (const v of unparseable) if (compareVersions(v, '1.0.0') !== null) throw new Error(`should not parse: ${v}`);
const names = { valid: ['0.1.0', '1.2.3', '1.2.3-rc.1', '9999.9999.999999'], invalid: ['', '1.2', '01234.0.0', '1.2.3+x', '../1.2.3', '1.2.3/x', '1.2.3 '] };
for (const v of names.valid) if (!AgentVersion.safeParse(v).success) throw new Error(`should be a version name: ${v}`);
for (const v of names.invalid) if (AgentVersion.safeParse(v).success) throw new Error(`should not be a version name: ${v}`);
const pattern = new RegExp(VERSION_PATTERN);
for (const v of [...names.valid, ...names.invalid]) if (pattern.test(v) !== AgentVersion.safeParse(v).success) throw new Error(`versionPattern drifted from AgentVersion at ${v}`);

json('version-order.json', {
  note: '`ascending` is strictly increasing under compareVersions; `unparseable` compares as null (fail closed); `names` follows versionPattern',
  ascending: ordered,
  equal: [['1.2.3', '1.2.3'], ['1.0.0-rc.1', '1.0.0-rc.1']],
  unparseable,
  names,
});

// --- manifests/ ----------------------------------------------------------------------------------

const MANIFESTS = join(ROOT, 'manifests');
rmSync(MANIFESTS, { recursive: true, force: true });
const pem = (k: { export: (o: { type: 'pkcs8'; format: 'pem' }) => string | Buffer }) => String(k.export({ type: 'pkcs8', format: 'pem' }));
const signing = pem(generateKeyPairSync('ed25519').privateKey);
const stranger = pem(generateKeyPairSync('ed25519').privateKey);
write(join(MANIFESTS, 'test-public-key.txt'), `# throwaway key the sample trees are signed with; never trusted by a real build\n${publicKeyHex(signing)}\n`);

const PLATFORM = 'darwin-arm64';
const VERSION = '1.2.3';
const baseFiles: Record<string, string> = {
  'agent.mjs': '// sample agent bundle\nconsole.log("agent");\n',
  node: '#!/bin/sh\n# stands in for the node binary\n',
  'command-host.mjs': '// sample command host\n',
  'browser-commands/index.js': 'export const commands = [];\n',
};

interface Case {
  name: string;
  dir: string;
  version: string;
  platform: string;
  expect: 'OK' | (typeof INTEGRITY_CODES)[number];
  files?: number;
}
const cases: Case[] = [];

function tree(name: string, dirVersion: string, opts: { files?: Record<string, string | null>; manifest?: (built: Buffer) => Buffer; key?: string; unsigned?: boolean; tamper?: Record<string, string> }) {
  const dir = join(MANIFESTS, name, dirVersion);
  const files = { ...baseFiles, ...opts.files };
  for (const [rel, content] of Object.entries(files)) if (content !== null) write(join(dir, rel), content);
  const built = buildManifest(dir, { version: VERSION, platform: PLATFORM });
  const manifest = opts.manifest ? opts.manifest(built) : built;
  write(join(dir, MANIFEST_FILE), manifest);
  if (!opts.unsigned) write(join(dir, SIGNATURE_FILE), signDetached(manifest, opts.key ?? signing));
  for (const [rel, content] of Object.entries(opts.tamper ?? {})) write(join(dir, rel), content);
  return `${name}/${dirVersion}`;
}

const edit = (fn: (doc: { files: Record<string, string> }) => void) => (built: Buffer) => {
  const doc = JSON.parse(built.toString('utf8')) as { files: Record<string, string> };
  fn(doc);
  return canonicalJson(doc);
};

const valid = tree('valid', VERSION, {});
cases.push({ name: 'valid', dir: valid, version: VERSION, platform: PLATFORM, expect: 'OK', files: Object.keys(baseFiles).length });
cases.push({ name: 'wrong platform', dir: valid, version: VERSION, platform: 'win32-x64', expect: 'PLATFORM_MISMATCH' });
cases.push({ name: 'a file changed after signing', dir: tree('hash-mismatch', VERSION, { tamper: { 'agent.mjs': '// tampered\n' } }), version: VERSION, platform: PLATFORM, expect: 'HASH_MISMATCH' });
cases.push({ name: 'directory name differs from the manifest version', dir: tree('version-mismatch', '1.2.4', {}), version: '1.2.4', platform: PLATFORM, expect: 'VERSION_MISMATCH' });
cases.push({ name: 'signed with a key that is not pinned', dir: tree('bad-signature', VERSION, { key: stranger }), version: VERSION, platform: PLATFORM, expect: 'BAD_SIGNATURE' });
cases.push({ name: 'no signature file', dir: tree('unsigned', VERSION, { unsigned: true }), version: VERSION, platform: PLATFORM, expect: 'MISSING' });
cases.push({ name: 'a file the manifest does not list', dir: tree('extra', VERSION, { tamper: { 'browser-commands/extra.js': 'export {};\n' } }), version: VERSION, platform: PLATFORM, expect: 'EXTRA' });
cases.push({
  name: 'a listed file is missing',
  dir: tree('missing', VERSION, { manifest: edit((d) => (d.files['node_modules/zzz.js'] = '0'.repeat(64))) }),
  version: VERSION,
  platform: PLATFORM,
  expect: 'MISSING',
});
cases.push({
  name: 'a manifest path escapes the directory',
  dir: tree('bad-manifest', VERSION, { manifest: edit((d) => (d.files['../escape.js'] = '0'.repeat(64))) }),
  version: VERSION,
  platform: PLATFORM,
  expect: 'BAD_MANIFEST',
});
cases.push({
  name: 'two manifest paths differ only by case',
  dir: tree('path-collision', VERSION, { manifest: edit((d) => (d.files['Agent.mjs'] = d.files['agent.mjs']!)) }),
  version: VERSION,
  platform: PLATFORM,
  expect: 'PATH_COLLISION',
});

// Git cannot be trusted to keep a symlink on every checkout, so these are made by the test: a link in a
// temporary directory pointing at manifests/<target>, verified through the link.
const symlinkRoots = [{ name: 'the release directory is a symlink to a valid tree', target: valid, version: VERSION, platform: PLATFORM, expect: 'NOT_REGULAR', path: '.' }];

json('manifests/cases.json', {
  note: 'verify <dir> as version <version> on <platform> with the key in test-public-key.txt; expect OK or the error code',
  cases,
  symlinkRootNote: 'create a symlink named <version> in a temporary directory pointing at manifests/<target>, verify the link as above; expect the error code for the manifest path <path>',
  symlinkRoots,
});
write(join(ROOT, '.gitattributes'), '# Byte-exact: the sample trees are hashed and signed.\n* -text\n');
console.log(`wrote ${ROOT} (${cases.length} manifest cases)`);
