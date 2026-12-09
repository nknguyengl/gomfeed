// Release manifests and the fixtures shared with the launcher: both sides must reach the same verdicts.
import { afterEach, describe, expect, it } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { cpSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AgentVersion } from '@gomfeed/contracts/agent';
import {
  INTEGRITY_CODES,
  IntegrityError,
  MANIFEST_FILE,
  RELEASE_PLATFORMS,
  SIGNATURE_FILE,
  buildManifest,
  canonicalJson,
  checkReleaseUrl,
  isSafeRelativePath,
  parsePublicKeys,
  publicKeyHex,
  releaseBaseUrl,
  releaseKeys,
  signDetached,
  verifyDetached,
  verifyTree,
} from '../src/integrity.ts';
import { dataDirFor, localDirFor, resolvePaths, updatesDirFor } from '../src/paths.ts';
import { BOOT_FAILURE_LIMIT, DATA_FILES, EXIT, LAUNCHER_ENV, LauncherState, STARTUP_WINDOW_SECONDS, UPDATE_FILES } from '../src/release-contract.ts';
import { compareVersions } from '../src/version.ts';
import { tempDir } from './helpers.ts';

const FIXTURES = resolve(import.meta.dirname, 'fixtures', 'release');
const fixture = <T>(name: string): T => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as T;
const FIXTURE_KEYS = parsePublicKeys(readFileSync(join(FIXTURES, 'manifests', 'test-public-key.txt'), 'utf8'));

const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
    return 'OK';
  } catch (err) {
    if (err instanceof IntegrityError) return err.code;
    throw err;
  }
};

const pem = () => String(generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }));

describe('shared release fixtures', () => {
  it('every sample tree gets the verdict the launcher must give too', () => {
    const { cases } = fixture<{ cases: { name: string; dir: string; version: string; platform: string; expect: string; files?: number }[] }>('manifests/cases.json');
    expect(cases.length).toBeGreaterThanOrEqual(10);
    for (const c of cases) {
      const dir = join(FIXTURES, 'manifests', c.dir);
      expect(codeOf(() => verifyTree(dir, { version: c.version, platform: c.platform }, FIXTURE_KEYS)), c.name).toBe(c.expect);
      if (c.files !== undefined) expect(verifyTree(dir, { version: c.version, platform: c.platform }, FIXTURE_KEYS).files).toBe(c.files);
    }
  });

  it.skipIf(process.platform === 'win32')('refuses a release directory that is a symlink, as the launcher does', () => {
    const { symlinkRoots } = fixture<{ symlinkRoots: { name: string; target: string; version: string; platform: string; expect: string; path: string }[] }>('manifests/cases.json');
    expect(symlinkRoots.length).toBeGreaterThanOrEqual(1);
    for (const c of symlinkRoots) {
      const { dir, cleanup } = tempDir();
      cleanups.push(cleanup);
      const link = join(dir, c.version);
      symlinkSync(join(FIXTURES, 'manifests', c.target), link, 'dir');
      const expected = { version: c.version, platform: c.platform };
      expect(codeOf(() => verifyTree(join(FIXTURES, 'manifests', c.target), expected, FIXTURE_KEYS)), `${c.name}: target`).toBe('OK');
      expect(() => verifyTree(link, expected, FIXTURE_KEYS), c.name).toThrow(expect.objectContaining({ code: c.expect, path: c.path }));
    }
  });

  it('the exit codes, file names and state file match contract.json', () => {
    const contract = fixture<Record<string, unknown>>('contract.json');
    expect(contract).toMatchObject({
      exitCodes: EXIT,
      updateFiles: UPDATE_FILES,
      dataFiles: DATA_FILES,
      launcherEnv: LAUNCHER_ENV,
      startupWindowSeconds: STARTUP_WINDOW_SECONDS,
      bootFailureLimit: BOOT_FAILURE_LIMIT,
      manifestFiles: { manifest: MANIFEST_FILE, signature: SIGNATURE_FILE },
      platforms: [...RELEASE_PLATFORMS],
      integrityCodes: [...INTEGRITY_CODES],
    });
    expect(LauncherState.parse(contract.launcherStateExample)).toEqual(contract.launcherStateExample);
    const pattern = new RegExp(contract.versionPattern as string);
    const { names } = fixture<{ names: { valid: string[]; invalid: string[] } }>('version-order.json');
    for (const v of [...names.valid, ...names.invalid]) expect(pattern.test(v), v).toBe(AgentVersion.safeParse(v).success);
  });

  it('computes the update area exactly as paths.json says', () => {
    const doc = fixture<{ updateDirs: { name: string; platform: NodeJS.Platform; home: string; env: Record<string, string>; expect: Record<string, string> }[]; manifestPaths: { valid: string[]; invalid: string[] } }>('paths.json');
    for (const v of doc.updateDirs) {
      const e = { platform: v.platform, home: v.home, env: v.env };
      const moduleDir = v.platform === 'win32' ? 'C:\\repo\\apps\\agent\\src' : '/repo/apps/agent/src';
      expect({ dataDir: dataDirFor(e), localDir: localDirFor(e), updatesDir: updatesDirFor(e), browsersDir: resolvePaths({ ...e, moduleDir }).browsersDir }, v.name).toEqual(v.expect);
    }
    for (const p of doc.manifestPaths.valid) expect(isSafeRelativePath(p), p).toBe(true);
    for (const p of doc.manifestPaths.invalid) expect(isSafeRelativePath(p), JSON.stringify(p)).toBe(false);
  });

  it('orders versions as version-order.json says', () => {
    const doc = fixture<{ ascending: string[]; equal: [string, string][]; unparseable: string[] }>('version-order.json');
    for (let i = 0; i < doc.ascending.length; i++) {
      for (let j = 0; j < doc.ascending.length; j++) {
        expect(Math.sign(compareVersions(doc.ascending[i]!, doc.ascending[j]!)!), `${doc.ascending[i]} vs ${doc.ascending[j]}`).toBe(Math.sign(i - j));
      }
    }
    for (const [a, b] of doc.equal) expect(compareVersions(a, b)).toBe(0);
    for (const v of doc.unparseable) expect(compareVersions(v, '1.0.0'), v).toBeNull();
  });
});

describe('integrity', () => {
  it('rebuilds the signed sample manifest byte for byte', () => {
    const dir = join(FIXTURES, 'manifests', 'valid', '1.2.3');
    expect(buildManifest(dir, { version: '1.2.3', platform: 'darwin-arm64' })).toEqual(readFileSync(join(dir, MANIFEST_FILE)));
    expect(canonicalJson({ b: 1, a: { d: [2], c: 'x' } }).toString()).toBe('{\n "a": {\n  "c": "x",\n  "d": [\n   2\n  ]\n },\n "b": 1\n}\n');
  });

  it.skipIf(process.platform === 'win32')('refuses a symlink in the tree, when building and when verifying', () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const tree = join(dir, '1.2.3');
    cpSync(join(FIXTURES, 'manifests', 'valid', '1.2.3'), tree, { recursive: true });
    symlinkSync('/etc/hosts', join(tree, 'link'));
    expect(codeOf(() => verifyTree(tree, { version: '1.2.3', platform: 'darwin-arm64' }, FIXTURE_KEYS))).toBe('NOT_REGULAR');
    expect(codeOf(() => buildManifest(tree, { version: '1.2.3', platform: 'darwin-arm64' }))).toBe('NOT_REGULAR');
  });

  it('signs and verifies detached signatures with any pinned key and nothing else', () => {
    const a = pem();
    const b = pem();
    const msg = Buffer.from('index bytes');
    const sig = signDetached(msg, a);
    expect(sig).toHaveLength(64);
    expect(verifyDetached(msg, sig, [publicKeyHex(b), publicKeyHex(a)])).toBe(true);
    expect(verifyDetached(msg, sig, [publicKeyHex(b)])).toBe(false);
    expect(verifyDetached(Buffer.from('index bytez'), sig, [publicKeyHex(a)])).toBe(false);
    expect(verifyDetached(msg, sig.subarray(0, 63), [publicKeyHex(a)])).toBe(false);
    expect(verifyDetached(msg, sig, [])).toBe(false);
  });

  it('a tree signed by an unpinned key, or verified with no key at all, is refused', () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const tree = join(dir, '2.0.0');
    cpSync(join(FIXTURES, 'manifests', 'valid', '1.2.3'), tree, { recursive: true });
    const key = pem();
    const manifest = buildManifest(tree, { version: '2.0.0', platform: 'win32-x64' });
    writeFileSync(join(tree, MANIFEST_FILE), manifest);
    writeFileSync(join(tree, SIGNATURE_FILE), signDetached(manifest, key));
    expect(verifyTree(tree, { version: '2.0.0', platform: 'win32-x64' }, [publicKeyHex(key)])).toEqual({ files: 4 });
    expect(codeOf(() => verifyTree(tree, { version: '2.0.0', platform: 'win32-x64' }, FIXTURE_KEYS))).toBe('BAD_SIGNATURE');
    expect(codeOf(() => verifyTree(tree, { version: '2.0.0', platform: 'win32-x64' }, []))).toBe('BAD_SIGNATURE');
  });

  it('reads the pinned key file: comments ignored, anything else must be a key', () => {
    expect(parsePublicKeys(`# comment\n\n${'AB'.repeat(32)}  # trailing\n${'0'.repeat(64)}\r\n`)).toEqual(['ab'.repeat(32), '0'.repeat(64)]);
    expect(() => parsePublicKeys('not-a-key')).toThrow(/64 hex/);
    // The repository pins exactly one release key; a second appears only while a key is rotated.
    expect(releaseKeys()).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
  });

  it('accepts https release URLs and plain http only on loopback', () => {
    expect(checkReleaseUrl('https://hub.example.com/agent-releases')).toBe('https://hub.example.com/agent-releases/');
    expect(checkReleaseUrl('http://127.0.0.1:8080/r/')).toBe('http://127.0.0.1:8080/r/');
    expect(checkReleaseUrl('http://localhost/r')).toBe('http://localhost/r/');
    for (const bad of ['http://hub.example.com/r', 'ftp://x/r', 'https://u:p@x/r', 'https://x/r?y=1', 'nope']) expect(() => checkReleaseUrl(bad), bad).toThrow();
    expect(releaseBaseUrl({})).toBeNull();
    expect(releaseBaseUrl({ GOMFEED_RELEASE_URL: 'http://127.0.0.1:9/x' })).toBe('http://127.0.0.1:9/x/');
  });
});
