// The release tool CI drives: manifest, signatures, a reproducible archive and the index, with a throwaway key.
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ReleaseIndex, signDetached, verifyTree } from '../src/integrity.ts';
import { systemTar } from '../src/self-update.ts';
import { archiveName, buildIndex, createArchive, verifyRelease } from '../scripts/release-manifest.ts';
import { tempDir, testReleaseKey, writeSignedVersion } from './helpers.ts';

const SCRIPT = resolve(import.meta.dirname, '..', 'scripts', 'release-manifest.ts');
const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const cli = (args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

function tree(root: string, version = '1.0.0'): string {
  const dir = join(root, 'tree', version);
  mkdirSync(join(dir, 'browser-commands'), { recursive: true });
  writeFileSync(join(dir, 'agent.mjs'), 'console.log(1);\n');
  writeFileSync(join(dir, 'node'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(join(dir, 'browser-commands', 'index.js'), '{}\n');
  return dir;
}

describe('release-manifest', () => {
  it('keygen, create, sign, verify, archive, index: the whole release path the workflow runs', () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const keyFile = join(dir, 'key.pem');
    const keygen = cli(['keygen', '--out', keyFile]);
    expect(keygen.status, keygen.stderr).toBe(0);
    const pub = keygen.stdout.trim();
    expect(pub).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(keyFile, 'utf8')).not.toContain(pub);
    if (process.platform !== 'win32') expect(statSync(keyFile).mode & 0o077).toBe(0);
    expect(cli(['keygen', '--out', keyFile]).status).toBe(1); // never overwrites a key
    writeFileSync(join(dir, 'keys.txt'), `# test\n${pub}\n`);
    const env = { TEST_SIGNING_KEY: readFileSync(keyFile, 'utf8') };

    const t = tree(dir);
    const meta = ['--version', '1.0.0', '--platform', 'darwin-arm64'];
    expect(cli(['create', '--dir', t, ...meta]).status).toBe(0);
    expect(cli(['create', '--check', '--dir', t, ...meta]).status).toBe(0);
    expect(cli(['create', '--check', '--dir', t, '--version', '1.0.0', '--platform', 'win32-x64']).status).toBe(1);
    expect(cli(['sign', '--in', join(t, 'manifest.json'), '--out', join(t, 'manifest.sig'), '--key-env', 'TEST_SIGNING_KEY'], env).status).toBe(0);
    expect(cli(['verify', '--dir', t, ...meta, '--keys', join(dir, 'keys.txt')]).stdout).toContain('3 files verified');
    expect(verifyTree(t, { version: '1.0.0', platform: 'darwin-arm64' }, [pub]).files).toBe(3);

    const release = join(dir, 'release');
    mkdirSync(join(release, '1.0.0'), { recursive: true });
    expect(cli(['archive', '--dir', t, '--out', join(release, '1.0.0', archiveName('1.0.0', 'darwin-arm64'))]).status).toBe(0);
    expect(cli(['index', '--version', '1.0.0', '--dir', release, '--out', join(release, 'index.json'), '--published-at', '2026-12-01T00:00:00.000Z']).status).toBe(0);
    const index = ReleaseIndex.parse(JSON.parse(readFileSync(join(release, 'index.json'), 'utf8')));
    expect(index.platforms['darwin-arm64']?.archive).toBe('1.0.0/agent-1.0.0-darwin-arm64.tar.gz');
    expect(cli(['sign', '--in', join(release, 'index.json'), '--out', join(release, 'index.json.sig'), '--key-env', 'TEST_SIGNING_KEY'], env).status).toBe(0);
    expect(cli(['verify', '--in', join(release, 'index.json'), '--keys', join(dir, 'keys.txt')]).status).toBe(0);
    appendFileSync(join(release, 'index.json'), ' ');
    expect(cli(['verify', '--in', join(release, 'index.json'), '--keys', join(dir, 'keys.txt')]).status).toBe(1);
  });

  it('refuses to sign a manifest the tree no longer matches, and never prints the key', () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const t = tree(dir);
    expect(cli(['create', '--dir', t, '--version', '1.0.0', '--platform', 'darwin-arm64']).status).toBe(0);
    appendFileSync(join(t, 'agent.mjs'), 'changed();\n');
    const r = cli(['sign', '--in', join(t, 'manifest.json'), '--out', join(t, 'manifest.sig'), '--key-env', 'K'], { K: testReleaseKey().pem });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/does not match the files/);
    expect(r.stdout + r.stderr).not.toContain('PRIVATE KEY');
    expect(cli(['sign', '--in', join(t, 'manifest.json'), '--out', join(t, 'x.sig'), '--key-env', 'UNSET_KEY_VAR']).stderr).toMatch(/UNSET_KEY_VAR is empty/);
    expect(cli(['create', '--dir', t]).status).toBe(2);
    expect(cli(['frobnicate']).status).toBe(2);
  });

  it('archives the same tree to the same bytes, and the system tar extracts what was signed', () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const { pem } = testReleaseKey();
    const src = writeSignedVersion(join(dir, 'a'), '2.0.0', 'darwin-arm64', pem, { 'agent.mjs': 'x\n', node: 'n\n', [`deep/${'d'.repeat(90)}/${'f'.repeat(60)}.js`]: 'long path\n' });
    const again = writeSignedVersion(join(dir, 'b'), '2.0.0', 'darwin-arm64', pem, { 'agent.mjs': 'x\n', node: 'n\n', [`deep/${'d'.repeat(90)}/${'f'.repeat(60)}.js`]: 'long path\n' });
    const archive = createArchive(src);
    // Signatures of the same bytes with the same ed25519 key are equal, so the two trees are identical.
    expect(createArchive(again).equals(archive)).toBe(true);

    const out = join(dir, 'out');
    mkdirSync(out);
    writeFileSync(join(dir, 'a.tar.gz'), archive);
    const r = spawnSync(systemTar(), ['-xzf', join(dir, 'a.tar.gz'), '-C', out], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(out, 'deep', 'd'.repeat(90), `${'f'.repeat(60)}.js`), 'utf8')).toBe('long path\n');

    mkdirSync(join(dir, 'release', '2.0.0'), { recursive: true });
    expect(() => buildIndex(join(dir, 'release'), '2.0.0', '2026-12-01T00:00:00.000Z')).toThrow(/no archive/);
  });

  it('verifies a release directory before it is published: signed index, exactly the listed archives', () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const { pem, pub } = testReleaseKey();
    const release = join(dir, 'release');
    mkdirSync(join(release, '1.2.0'), { recursive: true });
    for (const p of ['darwin-arm64', 'win32-x64'] as const) {
      const t = writeSignedVersion(join(dir, 'trees', p), '1.2.0', p, pem);
      writeFileSync(join(release, '1.2.0', archiveName('1.2.0', p)), createArchive(t));
    }
    const sign = () => {
      const index = buildIndex(release, '1.2.0', '2026-12-01T00:00:00.000Z');
      writeFileSync(join(release, 'index.json'), index);
      writeFileSync(join(release, 'index.json.sig'), signDetached(index, pem));
    };
    sign();
    writeFileSync(join(dir, 'keys.txt'), `${pub}\n`);
    expect(verifyRelease(release, [pub])).toEqual({ version: '1.2.0', archives: 2 });
    const ok = cli(['verify', '--release', release, '--keys', join(dir, 'keys.txt')]);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('release 1.2.0 verified (2 archives)');

    // Another key, an unlisted file, a changed archive, a missing archive: each is refused.
    expect(() => verifyRelease(release, [testReleaseKey().pub])).toThrow(/does not verify/);
    writeFileSync(join(release, '1.2.0', 'notes.txt'), 'x\n');
    expect(() => verifyRelease(release, [pub])).toThrow(/does not list: notes.txt/);
    expect(cli(['verify', '--release', release, '--keys', join(dir, 'keys.txt')]).status).toBe(1);
    rmSync(join(release, '1.2.0', 'notes.txt'));
    const win = join(release, '1.2.0', archiveName('1.2.0', 'win32-x64'));
    const winBytes = readFileSync(win);
    writeFileSync(win, Buffer.concat([winBytes.subarray(0, -1), Buffer.from([winBytes.at(-1)! ^ 1])]));
    expect(() => verifyRelease(release, [pub])).toThrow(/does not match its sha256/);
    appendFileSync(win, 'x');
    expect(() => verifyRelease(release, [pub])).toThrow(/bytes, index.json says/);
    rmSync(win);
    expect(() => verifyRelease(release, [pub])).toThrow(/missing|not a regular file/);
    if (process.platform !== 'win32') {
      writeFileSync(join(dir, 'outside.tar.gz'), winBytes);
      symlinkSync(join(dir, 'outside.tar.gz'), win);
      expect(() => verifyRelease(release, [pub])).toThrow(/not a regular file/);
    }
  });
});
