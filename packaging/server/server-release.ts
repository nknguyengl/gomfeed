#!/usr/bin/env node
// Release tooling for the desktop app's server payload (Node, hub, web, Postgres in one tree). It uses the
// agent's release mechanism: the same deterministic tar, the same signed index.json, the same pinned keys.
// Only the archive differs: zstd instead of gzip, and the tree may be large, so it is streamed.
import { closeSync, createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { constants, createZstdCompress, createZstdDecompress } from 'node:zlib';
import { PUBLIC_KEYS_FILE, RELEASE_PLATFORMS, type ReleasePlatform, isSafeRelativePath, parsePublicKeys, sha256File } from '../../apps/agent/src/integrity.ts';
import { fetchNode, nodeLicense } from '../../apps/agent/scripts/package-version.ts';
import { buildIndex, listFiles, tarChunks, verifyRelease } from '../../apps/agent/scripts/release-manifest.ts';

const USAGE = `usage: node packaging/server/server-release.ts <command>

  archive --dir <tree> --out <file.tar.zst>   deterministic tar of the tree's content, zstd level 19
  extract --archive <file.tar.zst> --out <dir>
                                              unpacks regular files only; refuses unsafe paths and links
  index --dir <root> --version <v> --out <index.json> [--published-at <iso>] [--min-app-version <v>]
                                              index of <root>/<v>/server-<v>-<platform>.tar.zst; an app
                                              older than --min-app-version asks to be updated first
  verify --release <root> [--keys <f>]        index.json.sig verifies, <root>/<v>/ holds exactly the listed archives
  prune-deps --app <dir>                      removes every installed package the app's dependency graph does not reach
  node --platform <p> --out <dir>             Node (packaging/agent/node-version.txt) checked against SHASUMS256.txt, with its LICENSE

  Sign index.json with: node apps/agent/scripts/release-manifest.ts sign --key-env <NAME> --in index.json --out index.json.sig
  Keys default to apps/agent/release/manifest-public-keys.txt.`;

class UsageError extends Error {}

/** The file name of one platform's server archive. */
export const serverArchiveName = (version: string, platform: string): string => `server-${version}-${platform}.tar.zst`;

/**
 * Writes the tar of `dir` through zstd to `out`. The same tree always gives the same bytes. Every path
 * must be one the unpacker accepts on every platform (printable ASCII, no `\` or `:`, no segment ending
 * in `.` or a space), so a payload that would fail on a user's machine fails here instead.
 */
export async function createServerArchive(dir: string, out: string, level = 19): Promise<void> {
  const unsafe = listFiles(dir).filter(({ rel }) => !isSafeRelativePath(rel));
  if (unsafe.length) throw new Error(`paths the unpacker refuses: ${unsafe.slice(0, 5).map(({ rel }) => JSON.stringify(rel)).join(', ')}`);
  await pipeline(
    Readable.from(tarChunks(dir)),
    createZstdCompress({ params: { [constants.ZSTD_c_compressionLevel]: level, [constants.ZSTD_c_checksumFlag]: 1 } }),
    createWriteStream(out, { mode: 0o644 }),
  );
}

const field = (block: Buffer, start: number, length: number): string => {
  const raw = block.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? length : end).toString('utf8');
};

const octalField = (block: Buffer, start: number, length: number): number => {
  const text = field(block, start, length).trim();
  if (!/^[0-7]+$/.test(text)) throw new Error(`bad tar header number '${text}'`);
  return Number.parseInt(text, 8);
};

/** The `path` record of a PAX extended header, if any. */
function paxPath(records: Buffer): string | undefined {
  let path: string | undefined;
  for (let at = 0; at < records.length; ) {
    const space = records.indexOf(0x20, at);
    const length = Number(records.subarray(at, space).toString('ascii'));
    if (space === -1 || !Number.isInteger(length) || length <= 0) throw new Error('bad PAX header');
    const [key, ...value] = records.subarray(space + 1, at + length - 1).toString('utf8').split('=');
    if (key === 'path') path = value.join('=');
    at += length;
  }
  return path;
}

/**
 * Unpacks a server archive into `out`, which must not exist yet. Only regular files and PAX headers are
 * accepted: a link, a device or a path that leaves `out` is an error. The tar is first decompressed to a
 * temporary file next to `out`, then read in blocks, so memory stays flat for a large payload.
 */
export async function extractServerArchive(archive: string, out: string): Promise<{ files: number }> {
  mkdirSync(dirname(out), { recursive: true });
  mkdirSync(out);
  const tarFile = `${out}.tar`;
  await pipeline(createReadStream(archive), createZstdDecompress(), createWriteStream(tarFile));
  const fd = openSync(tarFile, 'r');
  const block = Buffer.alloc(512);
  const readExact = (buf: Buffer): void => {
    for (let got = 0; got < buf.length; ) {
      const n = readSync(fd, buf, got, buf.length - got, null);
      if (n === 0) throw new Error('truncated tar');
      got += n;
    }
  };
  let files = 0;
  let nextPath: string | undefined;
  try {
    for (;;) {
      readExact(block);
      if (block.every((b) => b === 0)) break;
      const type = String.fromCharCode(block[156] ?? 0);
      const size = octalField(block, 124, 12);
      const padded = Math.ceil(size / 512) * 512;
      if (type === 'x') {
        const records = Buffer.alloc(padded);
        readExact(records);
        nextPath = paxPath(records.subarray(0, size));
        continue;
      }
      if (type !== '0' && type !== '\0') throw new Error(`tar entry of type '${type}' refused: only regular files are unpacked`);
      const prefix = field(block, 345, 155);
      const name = field(block, 0, 100);
      const rel = nextPath ?? (prefix ? `${prefix}/${name}` : name);
      nextPath = undefined;
      if (!isSafeRelativePath(rel)) throw new Error(`unsafe path in archive: ${JSON.stringify(rel)}`);
      const target = join(out, ...rel.split('/'));
      mkdirSync(dirname(target), { recursive: true });
      const mode = octalField(block, 100, 8) & 0o111 ? 0o755 : 0o644;
      const dest = openSync(target, 'wx', mode);
      try {
        const chunk = Buffer.alloc(1 << 20);
        for (let left = size; left > 0; ) {
          const part = chunk.subarray(0, Math.min(left, chunk.length));
          readExact(part);
          writeSync(dest, part);
          left -= part.length;
        }
      } finally {
        closeSync(dest);
      }
      if (padded > size) readExact(Buffer.alloc(padded - size));
      files += 1;
    }
  } finally {
    closeSync(fd);
    rmSync(tarFile, { force: true });
  }
  return { files };
}

type Manifest = {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};

const readManifest = (dir: string): Manifest => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Manifest;

/** Every package folder installed under `root` (scoped and nested ones too), parents before children. */
function installedPackages(root: string): string[] {
  const found: string[] = [];
  const scan = (modules: string): void => {
    if (!existsSync(modules)) return;
    for (const entry of readdirSync(modules).sort()) {
      if (entry.startsWith('.')) continue;
      const path = join(modules, entry);
      if (!lstatSync(path).isDirectory()) continue;
      const dirs = entry.startsWith('@') ? readdirSync(path).sort().map((n) => join(path, n)) : [path];
      for (const dir of dirs) {
        if (!existsSync(join(dir, 'package.json'))) continue;
        found.push(dir);
        scan(join(dir, 'node_modules'));
      }
    }
  };
  scan(join(root, 'node_modules'));
  return found;
}

/**
 * Removes every installed package of the app that its own dependency graph does not reach, resolving
 * names as Node does (nearest node_modules folder upward). The graph follows `dependencies`,
 * `optionalDependencies` and required peers, never optional peers: a lockfile shared by the workspace
 * resolves a library's optional peers (better-auth's `next`, `react`, `vitest`) for the app that has
 * them, and an install for another app carries them along although that app never loads them.
 */
export function pruneDependencies(app: string): { kept: number; removed: string[] } {
  const root = resolve(app);
  /** A folder of the app as a path relative to it, with `/` on every OS. */
  const rel = (dir: string): string => dir.slice(root.length + 1).split(sep).join('/');
  const lookup = (name: string, from: string): string | undefined => {
    for (let dir = from; ; dir = dirname(dir)) {
      const candidate = join(dir, 'node_modules', ...name.split('/'));
      if (existsSync(join(candidate, 'package.json'))) return candidate;
      if (dir === root || !dir.startsWith(root)) return undefined;
    }
  };
  const kept = new Set<string>();
  const queue: { name: string; from: string; required: boolean }[] = [];
  const enqueue = (dir: string, manifest: Manifest): void => {
    for (const name of Object.keys(manifest.dependencies ?? {})) queue.push({ name, from: dir, required: true });
    for (const name of Object.keys(manifest.optionalDependencies ?? {})) queue.push({ name, from: dir, required: false });
    for (const name of Object.keys(manifest.peerDependencies ?? {})) {
      if (!manifest.peerDependenciesMeta?.[name]?.optional) queue.push({ name, from: dir, required: false });
    }
  };
  enqueue(root, readManifest(root));
  for (let next = queue.shift(); next; next = queue.shift()) {
    const found = lookup(next.name, next.from);
    if (!found) {
      if (next.required) throw new Error(`${next.name}, needed by ${rel(next.from) || 'the app'}, is not installed`);
      continue;
    }
    if (kept.has(found)) continue;
    kept.add(found);
    enqueue(found, readManifest(found));
  }
  const removed: string[] = [];
  for (const dir of installedPackages(root)) {
    if (kept.has(dir) || !existsSync(dir)) continue;
    rmSync(dir, { recursive: true });
    removed.push(rel(dir));
  }
  return { kept: kept.size, removed };
}

const OPTIONS = {
  dir: { type: 'string' },
  out: { type: 'string' },
  archive: { type: 'string' },
  version: { type: 'string' },
  release: { type: 'string' },
  app: { type: 'string' },
  platform: { type: 'string' },
  keys: { type: 'string' },
  'published-at': { type: 'string' },
  'min-app-version': { type: 'string' },
} as const;

const need = (value: string | undefined, flag: string): string => {
  if (!value) throw new UsageError(`${flag} is required`);
  return value;
};

async function run(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  let values;
  try {
    ({ values } = parseArgs({ args: rest, options: OPTIONS, strict: true, allowPositionals: false }));
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
  switch (command) {
    case 'archive': {
      const out = resolve(need(values.out, '--out'));
      await createServerArchive(resolve(need(values.dir, '--dir')), out);
      console.log(`${out}: sha256 ${sha256File(out)}`);
      return;
    }
    case 'extract': {
      const out = resolve(need(values.out, '--out'));
      const { files } = await extractServerArchive(resolve(need(values.archive, '--archive')), out);
      console.log(`${out}: ${files} files`);
      return;
    }
    case 'index': {
      const version = need(values.version, '--version');
      if (!isSafeRelativePath(version)) throw new UsageError(`bad version ${version}`);
      const out = resolve(need(values.out, '--out'));
      const publishedAt = values['published-at'] ?? new Date().toISOString();
      const minApp = values['min-app-version'];
      // Given but empty (an empty pin file) would publish no minimum without a word.
      if (minApp !== undefined && !minApp.trim()) throw new UsageError('--min-app-version is empty');
      const bytes = buildIndex(resolve(need(values.dir, '--dir')), version, publishedAt, serverArchiveName, minApp?.trim());
      writeFileSync(out, bytes);
      console.log(`${out} written`);
      return;
    }
    case 'verify': {
      const root = resolve(need(values.release, '--release'));
      const keys = parsePublicKeys(readFileSync(values.keys ?? PUBLIC_KEYS_FILE, 'utf8'));
      if (keys.length === 0) throw new Error('no public key is pinned; nothing can verify');
      const r = verifyRelease(root, keys, serverArchiveName);
      console.log(`${root}: server release ${r.version} verified (${r.archives} archives)`);
      return;
    }
    case 'prune-deps': {
      const { kept, removed } = pruneDependencies(resolve(need(values.app, '--app')));
      for (const r of removed) console.log(`removed ${r}`);
      console.log(`${kept} packages kept, ${removed.length} removed`);
      return;
    }
    case 'node': {
      const platform = need(values.platform, '--platform');
      if (!(RELEASE_PLATFORMS as readonly string[]).includes(platform)) throw new UsageError(`unknown platform ${platform}`);
      const nodeVersion = readFileSync(new URL('../agent/node-version.txt', import.meta.url), 'utf8').trim();
      if (!/^\d+\.\d+\.\d+$/.test(nodeVersion)) throw new Error(`bad Node version '${nodeVersion}'`);
      const out = resolve(need(values.out, '--out'));
      const binary = await fetchNode({ nodeVersion, platform: platform as ReleasePlatform, targetDir: out });
      writeFileSync(join(out, 'LICENSE'), `${await nodeLicense({ nodeVersion })}\n`);
      console.log(`${binary}: Node ${nodeVersion} for ${platform}`);
      return;
    }
    default:
      throw new UsageError(command ? `unknown command ${command}` : 'a command is required');
  }
}

if (import.meta.main) {
  try {
    await run(process.argv.slice(2));
  } catch (err) {
    console.error(`server-release: ${err instanceof Error ? err.message : String(err)}`);
    if (err instanceof UsageError) console.error(USAGE);
    process.exitCode = err instanceof UsageError ? 2 : 1;
  }
}
