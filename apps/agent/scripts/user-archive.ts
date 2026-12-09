#!/usr/bin/env node
// The per-user install archives of gomfeed: each holds the whole install root the launcher runs from
// (`launcher`, `gomfeed`, `current` and `versions/<v>/`), as a tar.gz for macOS and a zip for Windows,
// plus the SHA256SUMS.txt that covers them. The install scripts unpack these.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { crc32, deflateRawSync } from 'node:zlib';
import { RELEASE_PLATFORMS, type ReleasePlatform } from '../src/integrity.ts';
import { createArchive } from './release-manifest.ts';

const USAGE = `usage: node apps/agent/scripts/user-archive.ts <command>

  build --version <v> --platform <p> --tree <versions/v> --bin <dir> --out <dir>
                       <out>/gomfeed-<v>-<p>.tar.gz (macOS) or .zip (Windows): the launcher and gomfeed
                       from <bin>, the signed version tree from <tree>, and \`current\` naming <v>
  sums --dir <dir>     <dir>/SHA256SUMS.txt for every archive in <dir>

  platforms: ${RELEASE_PLATFORMS.join(', ')}`;

export const SUMS_FILE = 'SHA256SUMS.txt';

class UsageError extends Error {}

const exe = (platform: ReleasePlatform) => (platform.startsWith('win32') ? '.exe' : '');

export const userArchiveName = (version: string, platform: ReleasePlatform): string =>
  `gomfeed-${version}-${platform}${platform.startsWith('win32') ? '.zip' : '.tar.gz'}`;

const ARCHIVE_NAME = /^gomfeed-[0-9A-Za-z.+-]+-(?:darwin|win32)-[0-9a-z]+\.(?:tar\.gz|zip)$/;

/** Lays out the install root in `out` (which must not exist yet) and returns it. */
export function stageInstallRoot(input: { version: string; platform: ReleasePlatform; tree: string; bin: string; out: string }): string {
  const { version, platform, tree, bin, out } = input;
  if (existsSync(out)) throw new Error(`${out} already exists`);
  for (const name of ['launcher', 'gomfeed']) {
    const from = join(bin, `${name}${exe(platform)}`);
    if (!existsSync(from)) throw new Error(`${from} is missing`);
  }
  if (!existsSync(join(tree, 'manifest.json')) || !existsSync(join(tree, 'manifest.sig'))) throw new Error(`${tree} is not a signed version tree`);
  mkdirSync(join(out, 'versions'), { recursive: true });
  for (const name of ['launcher', 'gomfeed']) cpSync(join(bin, `${name}${exe(platform)}`), join(out, `${name}${exe(platform)}`));
  cpSync(tree, join(out, 'versions', version), { recursive: true });
  writeFileSync(join(out, 'current'), `${version}\n`);
  return out;
}

/** Every regular file under `root`, `/`-separated and sorted. */
function filesUnder(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) visit(abs);
      else out.push(relative(root, abs).split(sep).join('/'));
    }
  };
  visit(root);
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * A zip of `dir` whose root is its content: entries sorted, deflated, dated 1980-01-01, with Unix modes
 * 0755 or 0644 like the tar archives. The same tree always gives the same bytes.
 */
export function createZip(dir: string): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01
  for (const rel of filesUnder(dir)) {
    const abs = join(dir, ...rel.split('/'));
    const data = readFileSync(abs);
    const packed = deflateRawSync(data, { level: 9 });
    const name = Buffer.from(rel, 'utf8');
    const crc = crc32(data);
    const mode = statSync(abs).mode & 0o111 ? 0o100755 : 0o100644;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE((3 << 8) | 20, 4); // made by Unix, 2.0
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt16LE(0, 12);
    entry.writeUInt16LE(DOS_DATE, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt16LE(0, 30); // extra
    entry.writeUInt16LE(0, 32); // comment
    entry.writeUInt16LE(0, 34); // disk
    entry.writeUInt16LE(0, 36); // internal attributes
    entry.writeUInt32LE((mode << 16) >>> 0, 38);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    central.push(entry, name);
    offset += local.length + name.length + packed.length;
  }
  const centralBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBytes, end]);
}

/** Builds the archive for one platform into `outDir` and returns its path. */
export function buildUserArchive(input: { version: string; platform: ReleasePlatform; tree: string; bin: string; outDir: string }): string {
  const stage = join(input.outDir, `.stage-${input.platform}`);
  rmSync(stage, { recursive: true, force: true });
  try {
    stageInstallRoot({ ...input, out: stage });
    const file = join(input.outDir, userArchiveName(input.version, input.platform));
    writeFileSync(file, input.platform.startsWith('win32') ? createZip(stage) : createArchive(stage));
    return file;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/** `sha256sum` lines for every gomfeed archive in `dir`, sorted by name. */
export function sha256Sums(dir: string): string {
  const names = readdirSync(dir).filter((n) => ARCHIVE_NAME.test(n)).sort();
  if (names.length === 0) throw new Error(`no gomfeed archive in ${dir}`);
  return names.map((n) => `${createHash('sha256').update(readFileSync(join(dir, n))).digest('hex')}  ${n}\n`).join('');
}

/** Parses SHA256SUMS.txt into a name -> hex map. */
export function parseSha256Sums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const m = /^([0-9a-f]{64}) [ *](\S+)$/.exec(line.trim());
    if (!m) throw new Error(`bad ${SUMS_FILE} line: ${line}`);
    out.set(m[2]!, m[1]!);
  }
  return out;
}

const need = (value: string | undefined, flag: string): string => {
  if (!value) throw new UsageError(`${flag} is required`);
  return value;
};

function run(argv: string[]): void {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { version: { type: 'string' }, platform: { type: 'string' }, tree: { type: 'string' }, bin: { type: 'string' }, out: { type: 'string' }, dir: { type: 'string' } },
  });
  switch (positionals[0]) {
    case 'build': {
      const platform = need(values.platform, '--platform');
      if (!(RELEASE_PLATFORMS as readonly string[]).includes(platform)) throw new UsageError(`unknown platform ${platform}`);
      const outDir = resolve(need(values.out, '--out'));
      mkdirSync(outDir, { recursive: true });
      const file = buildUserArchive({
        version: need(values.version, '--version'),
        platform: platform as ReleasePlatform,
        tree: resolve(need(values.tree, '--tree')),
        bin: resolve(need(values.bin, '--bin')),
        outDir,
      });
      console.log(`${file}: sha256 ${createHash('sha256').update(readFileSync(file)).digest('hex')}`);
      return;
    }
    case 'sums': {
      const dir = resolve(need(values.dir, '--dir'));
      writeFileSync(join(dir, SUMS_FILE), sha256Sums(dir));
      console.log(`${join(dir, SUMS_FILE)} written`);
      return;
    }
    default:
      throw new UsageError(positionals[0] ? `unknown command ${positionals[0]}` : 'a command is required');
  }
}

if (import.meta.main) {
  try {
    run(process.argv.slice(2));
  } catch (err) {
    console.error(`user-archive: ${err instanceof Error ? err.message : String(err)}`);
    if (err instanceof UsageError) console.error(USAGE);
    process.exitCode = err instanceof UsageError ? 2 : 1;
  }
}
