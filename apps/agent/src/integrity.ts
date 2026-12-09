// Signed release manifests: every file of a version directory with its sha256, signed with ed25519.
// Verification fails closed and follows the same rules, in the same order, as the launcher.
import { createHash, createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify, type KeyObject } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { AgentVersion } from '@gomfeed/contracts/agent';

export const MANIFEST_FILE = 'manifest.json';
export const SIGNATURE_FILE = 'manifest.sig';
const SIGNATURE_BYTES = 64;

export const RELEASE_PLATFORMS = ['darwin-arm64', 'darwin-x64', 'win32-x64'] as const;
export const ReleasePlatform = z.enum(RELEASE_PLATFORMS);
export type ReleasePlatform = z.infer<typeof ReleasePlatform>;

/** `darwin-arm64` style name of this machine; it may not be a platform anything is released for. */
export const currentPlatform = (): string => `${process.platform}-${process.arch}`;

export const INTEGRITY_CODES = [
  'BAD_SIGNATURE',
  'BAD_MANIFEST',
  'VERSION_MISMATCH',
  'PLATFORM_MISMATCH',
  'NOT_REGULAR',
  'MISSING',
  'EXTRA',
  'HASH_MISMATCH',
  'PATH_COLLISION',
] as const;
export type IntegrityCode = (typeof INTEGRITY_CODES)[number];

export class IntegrityError extends Error {
  readonly code: IntegrityCode;
  /** The manifest path the failure is about, when there is one. */
  readonly path: string | null;
  constructor(code: IntegrityCode, message: string, path: string | null = null) {
    super(message);
    this.name = 'IntegrityError';
    this.code = code;
    this.path = path;
  }
}

/**
 * A path inside a version directory as the manifest writes it: relative, `/`-separated, printable ASCII,
 * no `\` or `:` (drive letters, alternate data streams), no empty, `.` or `..` segment, and no segment
 * ending in `.` or a space (Windows drops those, so two entries could name one file).
 */
export function isSafeRelativePath(p: string): boolean {
  if (p.length === 0 || p.length > 1024 || !/^[\x20-\x7e]+$/.test(p) || /[\\:]/.test(p)) return false;
  return p.split('/').every((seg) => seg.length > 0 && seg !== '.' && seg !== '..' && !/[. ]$/.test(seg));
}

const RelativePath = z.string().refine(isSafeRelativePath, { message: 'not a safe relative POSIX path' });
const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

export const ReleaseManifest = z.strictObject({
  schema: z.literal(1),
  version: AgentVersion,
  platform: ReleasePlatform,
  files: z.record(RelativePath, Sha256Hex),
});
export type ReleaseManifest = z.infer<typeof ReleaseManifest>;

export const ReleaseIndexEntry = z.strictObject({
  archive: RelativePath,
  sha256: Sha256Hex,
  size: z.number().int().positive(),
});
export type ReleaseIndexEntry = z.infer<typeof ReleaseIndexEntry>;

export const ReleaseIndex = z.strictObject({
  schema: z.literal(1),
  version: AgentVersion,
  publishedAt: z.iso.datetime(),
  platforms: z.partialRecord(ReleasePlatform, ReleaseIndexEntry),
  /** The oldest desktop app that can run this release (server releases only); older apps update first. */
  minAppVersion: AgentVersion.optional(),
});
export type ReleaseIndex = z.infer<typeof ReleaseIndex>;

const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
};

/** The one serialization of manifests and indexes: sorted keys, one-space indent, trailing newline. */
export const canonicalJson = (value: unknown): Buffer => Buffer.from(`${JSON.stringify(sortKeys(value), null, 1)}\n`);

/** sha256 of a file, read in chunks so a 100 MB `node` binary is never held in memory at once. */
export function sha256File(path: string): string {
  const hash = createHash('sha256');
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    for (let n = readSync(fd, buf); n > 0; n = readSync(fd, buf)) hash.update(buf.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

type Entry = { rel: string; abs: string };

/** Every regular file under `root` except the manifest and its signature, sorted by path. Symlinks and specials throw. */
function walk(root: string): Entry[] {
  const out: Entry[] = [];
  const visit = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir)) {
      const rel = prefix ? `${prefix}/${name}` : name;
      const abs = join(dir, name);
      const st = lstatSync(abs); // never follows a symlink out of the tree
      if (st.isDirectory()) visit(abs, rel);
      else if (st.isFile()) out.push({ rel, abs });
      else throw new IntegrityError('NOT_REGULAR', `${rel} is not a regular file or directory (symlinks are refused)`, rel);
    }
  };
  visit(root, '');
  return out.filter((e) => e.rel !== MANIFEST_FILE && e.rel !== SIGNATURE_FILE).sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

/** Two manifest paths that name the same file on a case-insensitive file system. */
function findCollision(paths: string[]): string | null {
  const seen = new Set<string>();
  for (const p of paths) {
    const folded = p.toLowerCase();
    if (seen.has(folded)) return p;
    seen.add(folded);
  }
  return null;
}

/** Hashes every file of `dir` into a canonical manifest. Refuses symlinks, unsafe or colliding paths. */
export function buildManifest(dir: string, meta: { version: string; platform: string }): Buffer {
  const files: Record<string, string> = {};
  const entries = walk(dir);
  for (const { rel, abs } of entries) {
    if (!isSafeRelativePath(rel)) throw new IntegrityError('BAD_MANIFEST', `${rel} cannot be listed in a manifest`, rel);
    files[rel] = sha256File(abs);
  }
  const collision = findCollision(entries.map((e) => e.rel));
  if (collision) throw new IntegrityError('PATH_COLLISION', `${collision} differs from another path only by case`, collision);
  const parsed = ReleaseManifest.safeParse({ schema: 1, version: meta.version, platform: meta.platform, files });
  if (!parsed.success) throw new IntegrityError('BAD_MANIFEST', z.prettifyError(parsed.error));
  return canonicalJson(parsed.data);
}

const hexToBase64url = (hex: string) => Buffer.from(hex, 'hex').toString('base64url');

/** One public key per line, 64 hex chars; blank lines and `#` comments are ignored. */
export function parsePublicKeys(text: string): string[] {
  const keys: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    if (!/^[0-9a-fA-F]{64}$/.test(line)) throw new Error(`not an ed25519 public key (64 hex chars): ${line.slice(0, 80)}`);
    keys.push(line.toLowerCase());
  }
  return keys;
}

const publicKeyFromHex = (hex: string): KeyObject => createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: hexToBase64url(hex) }, format: 'jwk' });

/** Hex of the raw 32-byte public key of a PKCS#8 PEM ed25519 private key. */
export function publicKeyHex(privateKeyPem: string): string {
  const jwk = createPublicKey(createPrivateKey(privateKeyPem)).export({ format: 'jwk' });
  if (jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string') throw new Error('not an ed25519 key');
  return Buffer.from(jwk.x, 'base64url').toString('hex');
}

/** Raw 64-byte ed25519 signature over exactly `bytes`. Only release tooling signs. */
export function signDetached(bytes: Uint8Array, privateKeyPem: string): Buffer {
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the signing key is not an ed25519 key');
  return cryptoSign(null, bytes, key);
}

/** True when `sig` is a valid signature of `bytes` under any of the pinned keys. */
export function verifyDetached(bytes: Uint8Array, sig: Uint8Array, publicKeysHex: readonly string[]): boolean {
  if (sig.length !== SIGNATURE_BYTES) return false;
  return publicKeysHex.some((hex) => {
    try {
      return cryptoVerify(null, bytes, publicKeyFromHex(hex), sig);
    } catch {
      return false;
    }
  });
}

function readRequired(dir: string, name: string): Buffer {
  try {
    return readFileSync(join(dir, name));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new IntegrityError('MISSING', `${name} is missing`, name);
    throw err;
  }
}

/** Reads and checks the signed manifest of `dir` (signature, schema, paths); the files are not looked at. */
export function readSignedManifest(dir: string, keys: readonly string[]): ReleaseManifest {
  const bytes = readRequired(dir, MANIFEST_FILE);
  const sig = readRequired(dir, SIGNATURE_FILE);
  if (keys.length === 0) throw new IntegrityError('BAD_SIGNATURE', 'no release public key is pinned in this build');
  if (!verifyDetached(bytes, sig, keys)) throw new IntegrityError('BAD_SIGNATURE', 'the manifest signature does not verify against a pinned key');
  let doc: unknown;
  try {
    doc = JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    throw new IntegrityError('BAD_MANIFEST', `manifest is not JSON: ${(err as Error).message}`);
  }
  const parsed = ReleaseManifest.safeParse(doc);
  if (!parsed.success) throw new IntegrityError('BAD_MANIFEST', z.prettifyError(parsed.error).slice(0, 500));
  const paths = Object.keys(parsed.data.files);
  if (paths.includes(MANIFEST_FILE) || paths.includes(SIGNATURE_FILE)) throw new IntegrityError('BAD_MANIFEST', 'the manifest lists itself or its signature');
  const collision = findCollision(paths);
  if (collision) throw new IntegrityError('PATH_COLLISION', `${collision} differs from another manifest path only by case`, collision);
  return parsed.data;
}

/**
 * Verifies `dir` against its signed manifest. Order: signature, schema and paths, case collisions,
 * version, platform, non-regular files, extra files, missing files, hashes (each in path order).
 */
export function verifyTree(dir: string, expected: { version: string; platform: string }, keys: readonly string[]): { files: number } {
  // The release directory itself must be a real directory, not a link to one somewhere else.
  const root = lstatSync(dir, { throwIfNoEntry: false });
  if (root && !root.isDirectory()) throw new IntegrityError('NOT_REGULAR', 'the release directory is not a plain directory', '.');
  const manifest = readSignedManifest(dir, keys);
  if (manifest.version !== expected.version) {
    throw new IntegrityError('VERSION_MISMATCH', `the directory is ${expected.version} but its manifest says ${manifest.version}`);
  }
  if (manifest.platform !== expected.platform) {
    throw new IntegrityError('PLATFORM_MISMATCH', `the manifest is for ${manifest.platform}, this machine is ${expected.platform}`);
  }
  const actual = walk(dir);
  const listed = manifest.files;
  const extra = actual.find((e) => !Object.hasOwn(listed, e.rel));
  if (extra) throw new IntegrityError('EXTRA', `${extra.rel} is not listed in the manifest`, extra.rel);
  const present = new Set(actual.map((e) => e.rel));
  const missing = Object.keys(listed)
    .sort()
    .find((p) => !present.has(p));
  if (missing) throw new IntegrityError('MISSING', `${missing} is listed in the manifest but missing`, missing);
  for (const { rel, abs } of actual) {
    if (sha256File(abs) !== listed[rel]) throw new IntegrityError('HASH_MISMATCH', `${rel} does not match its manifest hash`, rel);
  }
  return { files: actual.length };
}

// Replaced with string literals by the bundler for a packaged build; undeclared when running from source.
declare const __GOMFEED_RELEASE_KEYS__: string | undefined;
declare const __GOMFEED_RELEASE_URL__: string | undefined;
declare const __GOMFEED_DEFAULT_URL__: string | undefined;

/** Path of the pinned key file in the repository, read only when running from source. */
export const PUBLIC_KEYS_FILE = new URL('../release/manifest-public-keys.txt', import.meta.url);

/** Public keys a release must be signed with. Empty means this build trusts no release at all. */
export function releaseKeys(): string[] {
  const text = typeof __GOMFEED_RELEASE_KEYS__ === 'string' ? __GOMFEED_RELEASE_KEYS__ : readFileSync(PUBLIC_KEYS_FILE, 'utf8');
  return parsePublicKeys(text);
}

/** https anywhere; plain http only to this machine, for local tests. The signature protects the content either way. */
export function checkReleaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`not a URL: ${raw}`);
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new Error(`release URL must be https: ${raw}`);
  if (url.username || url.password || url.search || url.hash) throw new Error(`release URL must not carry credentials, a query or a fragment: ${raw}`);
  return url.href.endsWith('/') ? url.href : `${url.href}/`;
}

/** Where releases are downloaded from: set at build time, `GOMFEED_RELEASE_URL` overrides it. Null when neither is set. */
export function releaseBaseUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const override = env.GOMFEED_RELEASE_URL?.trim();
  const built = typeof __GOMFEED_RELEASE_URL__ === 'string' ? __GOMFEED_RELEASE_URL__.trim() : '';
  const raw = override || built;
  return raw ? checkReleaseUrl(raw) : null;
}

/** The Gomfeed web address `login` and `setup` use without `--url`: `GOMFEED_URL`, else the one built into the release. */
export function defaultGomfeedUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const override = env.GOMFEED_URL?.trim();
  const built = typeof __GOMFEED_DEFAULT_URL__ === 'string' ? __GOMFEED_DEFAULT_URL__.trim() : '';
  return override || built || null;
}
