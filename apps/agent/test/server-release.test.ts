// The desktop server payload's release tool: a reproducible tar.zst, an unpacker that takes only regular
// files, and the agent's signed index naming server archives.
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { ReleaseIndex, signDetached } from '../src/integrity.ts';
import { systemTar } from '../src/self-update.ts';
import { createServerArchive, extractServerArchive, pruneDependencies, serverArchiveName } from '../../../packaging/server/server-release.ts';
import { tempDir, testReleaseKey } from './helpers.ts';

const SCRIPT = resolve(import.meta.dirname, '..', '..', '..', 'packaging', 'server', 'server-release.ts');
const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const cli = (args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

const LONG = `hub/node_modules/${'p'.repeat(120)}/lib/${'q'.repeat(90)}/index.js`;

function payload(root: string): string {
  const dir = join(root, 'payload');
  mkdirSync(join(dir, 'node'), { recursive: true });
  mkdirSync(join(dir, LONG, '..'), { recursive: true });
  writeFileSync(join(dir, 'VERSION'), '1.2.3\n');
  writeFileSync(join(dir, 'node', 'node'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(join(dir, LONG), 'export {};\n');
  return dir;
}

/** One ustar block for a regular file entry, with a valid checksum. */
function header(name: string, size: number, type = '0', linkname = ''): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, 'utf8');
  h.write('0000644\0', 100, 8, 'ascii');
  h.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  h.write('        ', 148, 8, 'ascii');
  h.write(type, 156, 1, 'ascii');
  h.write(linkname, 157, 100, 'utf8');
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return h;
}

describe('server-release', () => {
  it('archives the same tree to the same bytes, which the system tar and the unpacker both read', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const tree = payload(dir);
    await createServerArchive(tree, join(dir, 'a.tar.zst'));
    await createServerArchive(tree, join(dir, 'b.tar.zst'));
    expect(readFileSync(join(dir, 'b.tar.zst')).equals(readFileSync(join(dir, 'a.tar.zst')))).toBe(true);

    const out = join(dir, 'out');
    expect(await extractServerArchive(join(dir, 'a.tar.zst'), out)).toEqual({ files: 3 });
    expect(readFileSync(join(out, LONG), 'utf8')).toBe('export {};\n');
    // Windows keeps no execute bit, so a file's mode says nothing there.
    if (process.platform !== 'win32') {
      expect(statSync(join(out, 'node', 'node')).mode & 0o111).not.toBe(0);
      expect(statSync(join(out, 'VERSION')).mode & 0o111).toBe(0);
    }

    // A path longer than ustar holds goes in a PAX header, which the system tar reads too.
    const tarFile = join(dir, 'a.tar');
    writeFileSync(tarFile, zstdDecompressSync(readFileSync(join(dir, 'a.tar.zst'))));
    const sys = join(dir, 'sys');
    mkdirSync(sys);
    const r = spawnSync(systemTar(), ['-xf', tarFile, '-C', sys], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(sys, LONG), 'utf8')).toBe('export {};\n');
  });

  it('unpacks only regular files inside the target folder', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const cases: [string, Buffer][] = [
      ['symlink', Buffer.concat([header('evil', 0, '2', '/etc/passwd'), Buffer.alloc(1024)])],
      ['hard link', Buffer.concat([header('evil', 0, '1', 'VERSION'), Buffer.alloc(1024)])],
      ['parent path', Buffer.concat([header('../evil', 2), Buffer.from('x\n'), Buffer.alloc(510 + 1024)])],
      ['absolute path', Buffer.concat([header('/tmp/evil', 2), Buffer.from('x\n'), Buffer.alloc(510 + 1024)])],
      ['truncated', header('cut', 2048)],
    ];
    for (const [label, tar] of cases) {
      writeFileSync(join(dir, `${label}.tar.zst`), zstdCompressSync(tar));
      await expect(extractServerArchive(join(dir, `${label}.tar.zst`), join(dir, `out-${label}`)), label).rejects.toThrow(
        /type '[12]' refused|unsafe path|truncated tar/,
      );
    }
    expect(() => readFileSync(join(dir, 'evil'))).toThrow();
  });

  it('indexes, signs and verifies server archives with the agent mechanism, and refuses a changed byte', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const { pem, pub } = testReleaseKey();
    const keys = join(dir, 'keys.txt');
    writeFileSync(keys, `${pub}\n`);
    const release = join(dir, 'release');
    mkdirSync(join(release, '1.2.3'), { recursive: true });
    const archive = join(release, '1.2.3', serverArchiveName('1.2.3', 'darwin-arm64'));
    await createServerArchive(payload(dir), archive);

    const indexArgs = ['index', '--dir', release, '--version', '1.2.3', '--out', join(release, 'index.json'), '--published-at', '2026-12-09T00:00:00.000Z'];
    expect(cli([...indexArgs, '--min-app-version', '']).status).toBe(2);
    expect(cli([...indexArgs, '--min-app-version', '0.3.0']).status).toBe(0);
    expect(ReleaseIndex.parse(JSON.parse(readFileSync(join(release, 'index.json'), 'utf8'))).minAppVersion).toBe('0.3.0');
    expect(cli(indexArgs).status).toBe(0);
    const index = ReleaseIndex.parse(JSON.parse(readFileSync(join(release, 'index.json'), 'utf8')));
    expect(index.minAppVersion).toBeUndefined();
    expect(index.platforms['darwin-arm64']).toMatchObject({ archive: '1.2.3/server-1.2.3-darwin-arm64.tar.zst', size: statSync(archive).size });
    writeFileSync(join(release, 'index.json.sig'), signDetached(readFileSync(join(release, 'index.json')), pem));

    const ok = cli(['verify', '--release', release, '--keys', keys]);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toMatch(/server release 1\.2\.3 verified \(1 archives\)/);

    appendFileSync(archive, Buffer.from([0]));
    const bad = cli(['verify', '--release', release, '--keys', keys]);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toMatch(/bytes, index.json says/);
    expect(cli(['frobnicate']).status).toBe(2);
  });

  it('keeps only what the app needs, resolved the way Node finds packages', () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const app = join(dir, 'app');
    const pkg = (at: string, manifest: Record<string, unknown>) => {
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, 'package.json'), JSON.stringify(manifest));
    };
    const nm = (...names: string[]) => join(app, 'node_modules', ...names);
    pkg(app, { name: 'app', dependencies: { a: '1', '@s/x': '1' }, optionalDependencies: { absent: '1' } });
    pkg(nm('a'), { name: 'a', dependencies: { b: '2' }, peerDependencies: { p: '1', framework: '1' }, peerDependenciesMeta: { framework: { optional: true } } });
    pkg(nm('a', 'node_modules', 'b'), { name: 'b', version: '2' });
    pkg(nm('b'), { name: 'b', version: '1' });
    pkg(nm('p'), { name: 'p' });
    pkg(nm('framework'), { name: 'framework', dependencies: { heavy: '1' } });
    pkg(nm('heavy'), { name: 'heavy' });
    pkg(nm('@s', 'x'), { name: '@s/x', dependencies: { b: '1' } });
    pkg(nm('@s', 'unused'), { name: '@s/unused' });

    const { kept, removed } = pruneDependencies(app);
    expect(kept).toBe(5);
    expect(removed.sort()).toEqual(['node_modules/@s/unused', 'node_modules/framework', 'node_modules/heavy']);
    expect(statSync(nm('a', 'node_modules', 'b')).isDirectory()).toBe(true);
    expect(statSync(nm('b')).isDirectory()).toBe(true);

    pkg(nm('@s', 'x'), { name: '@s/x', dependencies: { gone: '1' } });
    expect(() => pruneDependencies(app)).toThrow(/gone, needed by node_modules\/@s\/x, is not installed/);
  });
});
