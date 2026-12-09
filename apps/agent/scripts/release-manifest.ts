#!/usr/bin/env node
// Release manifest tooling for CI and the release owner. Every check is the agent's own (src/integrity.ts).
// The signing key is only ever read from an environment variable and is never printed or written.
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import {
  IntegrityError,
  MANIFEST_FILE,
  RELEASE_PLATFORMS,
  ReleaseIndex,
  ReleaseManifest,
  SIGNATURE_FILE,
  PUBLIC_KEYS_FILE,
  buildManifest,
  canonicalJson,
  isSafeRelativePath,
  parsePublicKeys,
  publicKeyHex,
  sha256File,
  signDetached,
  verifyDetached,
  verifyTree,
  type ReleaseIndexEntry,
  type ReleasePlatform,
} from '../src/integrity.ts';

const USAGE = `usage: node apps/agent/scripts/release-manifest.ts <command>

  keygen --out <file>                         new ed25519 key: private key (PKCS#8 PEM, mode 0600) to <file>, public key hex to stdout
  create --dir <versions/v> --version <v> --platform <p> [--check]
                                              write <dir>/manifest.json (and drop a stale manifest.sig);
                                              with --check, write nothing and fail unless manifest.json matches the files
  sign --key-env <NAME> --in <file> --out <file.sig>
                                              detached signature; a manifest.json is first re-checked against its directory
  verify --dir <versions/v> --platform <p> [--version <v>] [--keys <f>]
  verify --in <file> [--sig <file.sig>] [--keys <f>]
  verify --release <root> [--keys <f>]
                                              a release ready to publish: <root>/index.json.sig verifies, and
                                              <root>/<v>/ holds exactly the archives the index lists, hashes and sizes matching
  archive --dir <versions/v> --out <file.tar.gz>
                                              deterministic tar.gz whose root is the content of <dir>
  index --dir <root> --version <v> --out <index.json> [--published-at <iso>]
                                              index of <root>/<v>/agent-<v>-<platform>.tar.gz

  platforms: ${RELEASE_PLATFORMS.join(', ')}; keys default to apps/agent/release/manifest-public-keys.txt`;

class UsageError extends Error {}

const need = (value: string | undefined, flag: string): string => {
  if (!value) throw new UsageError(`${flag} is required`);
  return value;
};

const platformArg = (value: string | undefined): ReleasePlatform => {
  const p = need(value, '--platform');
  if (!(RELEASE_PLATFORMS as readonly string[]).includes(p)) throw new UsageError(`unknown platform ${p}`);
  return p as ReleasePlatform;
};

function signingKey(envName: string): string {
  const pem = process.env[envName];
  if (!pem?.trim()) throw new Error(`environment variable ${envName} is empty`);
  return pem;
}

const keysFrom = (file: string | undefined): string[] => parsePublicKeys(readFileSync(file ?? PUBLIC_KEYS_FILE, 'utf8'));

// --- deterministic tar ---------------------------------------------------------------------------

/** Every regular file under `root`, `/`-separated and sorted; symlinks and special files are refused. */
export function listFiles(root: string): { rel: string; abs: string }[] {
  const out: { rel: string; abs: string }[] = [];
  const visit = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir).sort()) {
      const rel = prefix ? `${prefix}/${name}` : name;
      const abs = join(dir, name);
      const st = lstatSync(abs);
      if (st.isDirectory()) visit(abs, rel);
      else if (st.isFile()) out.push({ rel, abs });
      else throw new Error(`${rel} is not a regular file or directory`);
    }
  };
  visit(root, '');
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

const octal = (value: number, width: number): string => `${value.toString(8).padStart(width - 1, '0')}\0`;

/** Splits a path into ustar `prefix` (≤155) and `name` (≤100) at a `/`, or null when it does not fit. */
function splitName(rel: string): { name: string; prefix: string } | null {
  if (Buffer.byteLength(rel) <= 100) return { name: rel, prefix: '' };
  for (let i = rel.indexOf('/'); i !== -1; i = rel.indexOf('/', i + 1)) {
    const prefix = rel.slice(0, i);
    const name = rel.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return { name, prefix };
  }
  return null;
}

const padTo512 = (length: number): Buffer => Buffer.alloc((512 - (length % 512)) % 512);

function ustarHeader({ name, prefix }: { name: string; prefix: string }, size: number, mode: number, type: '0' | 'x'): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, 'utf8');
  h.write(octal(mode, 8), 100, 8, 'ascii');
  h.write(octal(0, 8), 108, 8, 'ascii'); // uid
  h.write(octal(0, 8), 116, 8, 'ascii'); // gid
  h.write(octal(size, 12), 124, 12, 'ascii');
  h.write(octal(0, 12), 136, 12, 'ascii'); // mtime
  h.write('        ', 148, 8, 'ascii'); // checksum placeholder
  h.write(type, 156, 1, 'ascii'); // regular file, or a PAX header for the entry after it
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  h.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return h;
}

/**
 * The header of one regular file. A path too long for ustar gets a PAX `path` record first (POSIX
 * pax, read by every current tar), with a truncated ustar name after it.
 */
function tarHeader(rel: string, size: number, mode: number): Buffer {
  const split = splitName(rel);
  if (split) return ustarHeader(split, size, mode, '0');
  const body = `path=${rel}\n`;
  // The record length counts its own digits.
  let length = Buffer.byteLength(body) + 2;
  while (Buffer.byteLength(`${length} ${body}`) !== length) length += 1;
  const record = Buffer.from(`${length} ${body}`);
  const short = { name: rel.slice(-100), prefix: '' };
  return Buffer.concat([ustarHeader({ name: 'PaxHeader', prefix: '' }, record.length, 0o644, 'x'), record, padTo512(record.length), ustarHeader(short, size, mode, '0')]);
}

/**
 * The tar stream of a directory, one chunk per header or file: entries sorted by path, owner 0:0,
 * mtime 0, mode 0755 for files with an execute bit and 0644 otherwise. The same tree always gives
 * the same bytes. Files are read one at a time, so a large tree never sits in memory whole.
 */
export function* tarChunks(dir: string): Generator<Buffer> {
  for (const { rel, abs } of listFiles(dir)) {
    const data = readFileSync(abs);
    const mode = statSync(abs).mode & 0o111 ? 0o755 : 0o644;
    yield tarHeader(rel, data.length, mode);
    yield data;
    const pad = padTo512(data.length);
    if (pad.length) yield pad;
  }
  yield Buffer.alloc(1024);
}

/**
 * The tar.gz of a version directory: entries sorted by path, owner 0:0, mtime 0, mode 0755 for files
 * with an execute bit and 0644 otherwise. The same tree always gives the same bytes.
 */
export function createArchive(dir: string): Buffer {
  return gzipSync(Buffer.concat([...tarChunks(dir)]), { level: 9 });
}

export const archiveName = (version: string, platform: string): string => `agent-${version}-${platform}.tar.gz`;

/** The file name of one platform's archive in a release: the agent's by default. */
export type ArchiveName = (version: string, platform: string) => string;

/** index.json for every platform archive found under `<root>/<version>/`. */
export function buildIndex(root: string, version: string, publishedAt: string, nameOf: ArchiveName = archiveName, minAppVersion?: string): Buffer {
  const platforms: Partial<Record<ReleasePlatform, ReleaseIndexEntry>> = {};
  for (const p of RELEASE_PLATFORMS) {
    const archive = `${version}/${nameOf(version, p)}`;
    const file = join(root, ...archive.split('/'));
    if (!existsSync(file)) continue;
    platforms[p] = { archive, sha256: sha256File(file), size: statSync(file).size };
  }
  if (Object.keys(platforms).length === 0) throw new Error(`no archive found under ${join(root, version)}`);
  return canonicalJson(ReleaseIndex.parse({ schema: 1, version, publishedAt, platforms, ...(minAppVersion ? { minAppVersion } : {}) }));
}

/**
 * Checks a release directory as it is published (`index.json`, `index.json.sig`, `<version>/`): the index
 * signature verifies against `keys`, and the version folder holds exactly the archives the index lists, each
 * with the signed hash and size. Anything else in the version folder is an error, because publishing copies
 * the folder whole. Other entries of `root` are not looked at.
 */
export function verifyRelease(root: string, keys: readonly string[], nameOf: ArchiveName = archiveName): { version: string; archives: number } {
  const indexFile = join(root, 'index.json');
  const bytes = readFileSync(indexFile);
  if (!verifyDetached(bytes, readFileSync(`${indexFile}.sig`), keys)) throw new Error(`${indexFile}.sig does not verify against a pinned key`);
  const index = ReleaseIndex.parse(JSON.parse(bytes.toString('utf8')));
  const listed = new Set<string>();
  for (const p of RELEASE_PLATFORMS) {
    const entry = index.platforms[p];
    if (!entry) continue;
    const expected = `${index.version}/${nameOf(index.version, p)}`;
    if (entry.archive !== expected) throw new Error(`index.json lists ${entry.archive} for ${p}, expected ${expected}`);
    const file = join(root, ...expected.split('/'));
    // A link is refused: the upload copies regular files only.
    if (!existsSync(file) || !lstatSync(file).isFile()) throw new Error(`${expected} is listed in index.json but is not a regular file`);
    const size = statSync(file).size;
    if (size !== entry.size) throw new Error(`${expected} is ${size} bytes, index.json says ${entry.size}`);
    if (sha256File(file) !== entry.sha256) throw new Error(`${expected} does not match its sha256 in index.json`);
    listed.add(basename(file));
  }
  if (listed.size === 0) throw new Error('index.json lists no archive');
  const extra = readdirSync(join(root, index.version)).filter((name) => !listed.has(name) || !lstatSync(join(root, index.version, name)).isFile());
  if (extra.length > 0) throw new Error(`${index.version}/ holds files index.json does not list: ${extra.sort().join(', ')}`);
  return { version: index.version, archives: listed.size };
}

// --- commands ------------------------------------------------------------------------------------

const OPTIONS = {
  out: { type: 'string' },
  dir: { type: 'string' },
  in: { type: 'string' },
  sig: { type: 'string' },
  release: { type: 'string' },
  version: { type: 'string' },
  platform: { type: 'string' },
  check: { type: 'boolean' },
  'key-env': { type: 'string' },
  keys: { type: 'string' },
  'published-at': { type: 'string' },
} as const;

/** The manifest of `dir` rebuilt from its files must equal the one on disk byte for byte. */
function requireManifestMatches(dir: string): Buffer {
  const current = readFileSync(join(dir, MANIFEST_FILE));
  const manifest = ReleaseManifest.parse(JSON.parse(current.toString('utf8')));
  const rebuilt = buildManifest(dir, { version: manifest.version, platform: manifest.platform });
  if (!rebuilt.equals(current)) throw new Error(`${join(dir, MANIFEST_FILE)} does not match the files in ${dir}`);
  return current;
}

function parseOptions(args: string[]) {
  try {
    return parseArgs({ args, options: OPTIONS, strict: true, allowPositionals: false });
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
}

function run(argv: string[]): void {
  const [command, ...rest] = argv;
  const { values } = parseOptions(rest);
  switch (command) {
    case 'keygen': {
      const out = resolve(need(values.out, '--out'));
      const { privateKey } = generateKeyPairSync('ed25519');
      const pem = String(privateKey.export({ type: 'pkcs8', format: 'pem' }));
      writeFileSync(out, pem, { mode: 0o600, flag: 'wx' }); // never overwrite an existing key
      console.log(publicKeyHex(pem));
      console.error(`private key written to ${out} (mode 0600); store it offline and delete this copy`);
      return;
    }
    case 'create': {
      const dir = resolve(need(values.dir, '--dir'));
      const meta = { version: need(values.version, '--version'), platform: platformArg(values.platform) };
      const manifest = buildManifest(dir, meta);
      if (values.check) {
        const current = readFileSync(join(dir, MANIFEST_FILE));
        const parsed = ReleaseManifest.parse(JSON.parse(current.toString('utf8')));
        if (parsed.version !== meta.version || parsed.platform !== meta.platform) throw new Error(`${join(dir, MANIFEST_FILE)} is for ${parsed.version} ${parsed.platform}`);
        if (!manifest.equals(current)) throw new Error(`${join(dir, MANIFEST_FILE)} does not match the files in ${dir}`);
        console.log(`${join(dir, MANIFEST_FILE)}: matches the files`);
        return;
      }
      rmSync(join(dir, SIGNATURE_FILE), { force: true });
      writeFileSync(join(dir, MANIFEST_FILE), manifest);
      console.log(`${join(dir, MANIFEST_FILE)}: ${Object.keys(ReleaseManifest.parse(JSON.parse(manifest.toString('utf8'))).files).length} files`);
      return;
    }
    case 'sign': {
      const key = signingKey(need(values['key-env'], '--key-env'));
      const file = resolve(need(values.in, '--in'));
      const out = resolve(need(values.out, '--out'));
      // A manifest is signed only for the files it describes: never sign one the tree no longer matches.
      const bytes = basename(file) === MANIFEST_FILE ? requireManifestMatches(dirname(file)) : readFileSync(file);
      writeFileSync(out, signDetached(bytes, key));
      console.log(`signed ${file} -> ${out}`);
      return;
    }
    case 'verify': {
      const keys = keysFrom(values.keys);
      if (keys.length === 0) throw new Error('no public key is pinned; nothing can verify');
      if (values.release) {
        const root = resolve(values.release);
        const r = verifyRelease(root, keys);
        console.log(`${root}: release ${r.version} verified (${r.archives} archives)`);
        return;
      }
      if (values.dir) {
        const dir = resolve(values.dir);
        const r = verifyTree(dir, { version: values.version ?? basename(dir), platform: platformArg(values.platform) }, keys);
        console.log(`${dir}: ${r.files} files verified`);
        return;
      }
      const file = resolve(need(values.in, '--dir or --in'));
      const sig = values.sig ? resolve(values.sig) : `${file}.sig`;
      if (!verifyDetached(readFileSync(file), readFileSync(sig), keys)) throw new Error(`${sig} does not verify against a pinned key`);
      console.log(`${file}: signature verified`);
      return;
    }
    case 'archive': {
      const out = resolve(need(values.out, '--out'));
      writeFileSync(out, createArchive(resolve(need(values.dir, '--dir'))));
      console.log(`${out}: sha256 ${createHash('sha256').update(readFileSync(out)).digest('hex')}`);
      return;
    }
    case 'index': {
      const root = resolve(need(values.dir, '--dir'));
      const out = resolve(need(values.out, '--out'));
      const version = need(values.version, '--version');
      if (!isSafeRelativePath(version)) throw new UsageError(`bad version ${version}`);
      writeFileSync(out, buildIndex(root, version, values['published-at'] ?? new Date().toISOString()));
      console.log(`${out} written`);
      return;
    }
    default:
      throw new UsageError(command ? `unknown command ${command}` : 'a command is required');
  }
}

if (import.meta.main) {
  try {
    run(process.argv.slice(2));
  } catch (err) {
    const code = err instanceof IntegrityError ? `${err.code}: ` : '';
    console.error(`release-manifest: ${code}${err instanceof Error ? err.message : String(err)}`);
    if (err instanceof UsageError) console.error(USAGE);
    process.exitCode = err instanceof UsageError ? 2 : 1;
  }
}
