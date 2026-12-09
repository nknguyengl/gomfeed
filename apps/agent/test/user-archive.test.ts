// The per-user install archives and their SHA256SUMS.txt.
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { verifyTree } from '../src/integrity.ts';
import { systemTar } from '../src/self-update.ts';
import { SUMS_FILE, buildUserArchive, createZip, parseSha256Sums, sha256Sums, userArchiveName } from '../scripts/user-archive.ts';
import { tempDir, testReleaseKey, writeSignedVersion } from './helpers.ts';

const SCRIPT = resolve(import.meta.dirname, '..', 'scripts', 'user-archive.ts');
const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

function fixture(platform: 'darwin-arm64' | 'win32-x64') {
  const { dir, cleanup } = tempDir();
  cleanups.push(cleanup);
  const key = testReleaseKey();
  const tree = writeSignedVersion(join(dir, 'tree'), '1.2.0', platform, key.pem);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const exe = platform === 'win32-x64' ? '.exe' : '';
  writeFileSync(join(bin, `launcher${exe}`), 'launcher\n', { mode: 0o755 });
  writeFileSync(join(bin, `gomfeed${exe}`), 'gomfeed\n', { mode: 0o755 });
  return { dir, tree, bin, exe, key };
}

function unpack(archive: string, into: string): string {
  mkdirSync(into, { recursive: true });
  // GNU tar (Linux) cannot read a zip; bsdtar on macOS and Windows reads both.
  const zipOnLinux = archive.endsWith('.zip') && process.platform === 'linux';
  const r = zipOnLinux
    ? spawnSync('unzip', ['-q', archive, '-d', into], { encoding: 'utf8' })
    : spawnSync(systemTar(), ['-xf', archive, '-C', into], { encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  return into;
}

const listed = (root: string, rel = ''): string[] =>
  readdirSync(join(root, rel)).sort().flatMap((n) => (statSync(join(root, rel, n)).isDirectory() ? listed(root, rel ? `${rel}/${n}` : n) : [rel ? `${rel}/${n}` : n]));

describe('user archives', () => {
  it.each(['darwin-arm64', 'win32-x64'] as const)('%s: unpacks to the install root the launcher runs from', (platform) => {
    const f = fixture(platform);
    const out = join(f.dir, 'out');
    mkdirSync(out);
    const file = buildUserArchive({ version: '1.2.0', platform, tree: f.tree, bin: f.bin, outDir: out });
    expect(file).toBe(join(out, userArchiveName('1.2.0', platform)));
    expect(readdirSync(out)).toEqual([userArchiveName('1.2.0', platform)]); // no staging left behind

    const S = unpack(file, join(f.dir, 'S'));
    expect(listed(S)).toEqual([
      'current',
      `gomfeed${f.exe}`,
      `launcher${f.exe}`,
      'versions/1.2.0/agent.mjs',
      'versions/1.2.0/browser-commands/index.js',
      'versions/1.2.0/manifest.json',
      'versions/1.2.0/manifest.sig',
      'versions/1.2.0/node',
    ]);
    expect(readFileSync(join(S, 'current'), 'utf8')).toBe('1.2.0\n');
    expect(verifyTree(join(S, 'versions', '1.2.0'), { version: '1.2.0', platform }, [f.key.pub]).files).toBe(3);
    if (process.platform !== 'win32') {
      for (const exec of [`launcher${f.exe}`, `gomfeed${f.exe}`, 'versions/1.2.0/node']) expect(statSync(join(S, exec)).mode & 0o111, exec).not.toBe(0);
      expect(statSync(join(S, 'current')).mode & 0o111).toBe(0);
    }
  });

  it('builds the same zip from the same tree', () => {
    const f = fixture('win32-x64');
    expect(createZip(f.tree).equals(createZip(f.tree))).toBe(true);
  });

  it('refuses an unsigned tree or a missing binary', () => {
    const f = fixture('darwin-arm64');
    const out = join(f.dir, 'out');
    mkdirSync(out);
    expect(() => buildUserArchive({ version: '1.2.0', platform: 'win32-x64', tree: f.tree, bin: f.bin, outDir: out })).toThrow(/launcher\.exe is missing/);
    expect(() => buildUserArchive({ version: '1.2.0', platform: 'darwin-arm64', tree: f.bin, bin: f.bin, outDir: out })).toThrow(/not a signed version tree/);
    expect(readdirSync(out)).toEqual([]);
  });

  it('writes SHA256SUMS.txt for the archives only, through the CLI', () => {
    const f = fixture('darwin-arm64');
    const out = join(f.dir, 'out');
    const build = spawnSync(process.execPath, [SCRIPT, 'build', '--version', '1.2.0', '--platform', 'darwin-arm64', '--tree', f.tree, '--bin', f.bin, '--out', out], { encoding: 'utf8' });
    expect(build.status, build.stderr).toBe(0);
    writeFileSync(join(out, 'notes.txt'), 'not an archive\n');
    expect(spawnSync(process.execPath, [SCRIPT, 'sums', '--dir', out]).status).toBe(0);
    const sums = parseSha256Sums(readFileSync(join(out, SUMS_FILE), 'utf8'));
    expect([...sums.keys()]).toEqual(['gomfeed-1.2.0-darwin-arm64.tar.gz']);
    const check = spawnSync('shasum', ['-a', '256', '-c', SUMS_FILE], { cwd: out, encoding: 'utf8' });
    if (!check.error) expect(check.status, check.stdout + check.stderr).toBe(0);
    expect(spawnSync(process.execPath, [SCRIPT, 'build', '--platform', 'linux-x64']).status).toBe(2);
  });
});
