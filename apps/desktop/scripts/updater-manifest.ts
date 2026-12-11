#!/usr/bin/env node
// Writes and checks desktop-update.json, the file the Gomfeed app reads once a day to find a newer version
// of itself (src-tauri/src/app_update.rs). The update files are signed by `tauri signer sign --app-version`;
// this script only reads those signatures and checks them against the public key the app trusts
// (tauri.conf.json plugins.updater.pubkey), the way the app does before it installs anything.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';

const USAGE = `usage: node apps/desktop/scripts/updater-manifest.ts <command>

  pubkey --config <tauri.conf.json>           print the updater public key the app trusts; fails when there is none
  write --version <v> --base <https url> --mac <app.tar.gz> --windows <setup.exe> --out <json> [--date <iso>]
                                              desktop-update.json from the files and the <file>.sig beside each
  check --manifest <json> --dir <dir> --pubkey-file <file>
                                              every platform's file is in <dir>, signed by that key for the
                                              manifest's version, and served from download/v<version>/`;

/** The platforms the app asks for: the universal macOS app serves both Mac kinds. */
export const PLATFORMS = ['darwin-aarch64', 'darwin-x86_64', 'windows-x86_64'] as const;
export type Platform = (typeof PLATFORMS)[number];

export interface UpdateManifest {
  version: string;
  pub_date: string;
  platforms: Record<Platform, { url: string; signature: string }>;
}

class UsageError extends Error {}

// The release's version pattern (AgentVersion in packages/contracts). The app itself skips pre-releases, and
// only a stable release reaches latest/download/, where the app looks.
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}(-[0-9A-Za-z.-]{1,32})?$/;

function lines(base64: string, what: string): string[] {
  const text = Buffer.from(base64.trim(), 'base64').toString('utf8');
  const out = text.split('\n').map((line) => line.replace(/\r$/, ''));
  if (out.length < 2) throw new Error(`${what} is not a minisign text`);
  return out;
}

/** A minisign public key, as Tauri stores it: the whole key file in base64. */
export function parsePublicKey(base64: string): { keyId: Buffer; key: Buffer } {
  const raw = Buffer.from(lines(base64, 'the public key')[1]!, 'base64');
  if (raw.length !== 42 || raw.subarray(0, 2).toString('latin1') !== 'Ed') throw new Error('the public key is not an ed25519 minisign key');
  return { keyId: raw.subarray(2, 10), key: raw.subarray(10) };
}

/**
 * Checks a Tauri signature (the .sig file's text) over `data` with `publicKey`, as minisign does: the
 * signature over the file's BLAKE2b-512 hash, then the global signature over it and the trusted comment.
 * Returns the trusted comment, which only then can be believed.
 */
export function verifySignature(data: Buffer, signature: string, publicKey: string): string {
  const { keyId, key } = parsePublicKey(publicKey);
  const [, sigLine, trustedLine, globalLine] = lines(signature, 'the signature');
  const raw = Buffer.from(sigLine ?? '', 'base64');
  if (raw.length !== 74) throw new Error('the signature has the wrong length');
  const algorithm = raw.subarray(0, 2).toString('latin1');
  if (algorithm !== 'ED' && algorithm !== 'Ed') throw new Error(`unknown signature algorithm ${algorithm}`);
  if (!raw.subarray(2, 10).equals(keyId)) {
    throw new Error(`signed by key ${hex(raw.subarray(2, 10))}, not the trusted key ${hex(keyId)}`);
  }
  const prefix = 'trusted comment: ';
  if (!trustedLine?.startsWith(prefix)) throw new Error('the signature has no trusted comment');
  const trusted = trustedLine.slice(prefix.length);
  const pub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key.toString('base64url') }, format: 'jwk' });
  const message = algorithm === 'ED' ? createHash('blake2b512').update(data).digest() : data;
  const sig = raw.subarray(10);
  if (!verify(null, message, pub, sig)) throw new Error('the signature does not match the file');
  const global = Buffer.from(globalLine ?? '', 'base64');
  if (!verify(null, Buffer.concat([sig, Buffer.from(trusted, 'utf8')]), pub, global)) {
    throw new Error('the trusted comment is not signed');
  }
  return trusted;
}

function hex(id: Buffer): string {
  // minisign prints key ids little-endian.
  return Buffer.from(id).reverse().toString('hex').toUpperCase();
}

/** The `version:` field of a trusted comment, as the app reads it; null when the signer did not add one. */
export function signedVersion(trusted: string): string | null {
  for (const field of trusted.split('\t')) if (field.startsWith('version:')) return field.slice('version:'.length);
  return null;
}

/** The download folder of one version; never `latest/`, which the next release replaces. */
export function versionFolder(base: string, version: string): string {
  const url = new URL(base);
  if (url.protocol !== 'https:' || url.search || url.hash) throw new Error(`the base must be an https URL without query: ${base}`);
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}/download/v${version}/`;
}

export function buildManifest(args: {
  version: string;
  base: string;
  date: string;
  mac: { file: string; signature: string };
  windows: { file: string; signature: string };
}): UpdateManifest {
  if (!VERSION.test(args.version)) throw new Error(`not a release version: ${args.version}`);
  if (Number.isNaN(Date.parse(args.date))) throw new Error(`not a date: ${args.date}`);
  const folder = versionFolder(args.base, args.version);
  const mac = { url: folder + encodeURIComponent(basename(args.mac.file)), signature: args.mac.signature.trim() };
  return {
    version: args.version,
    pub_date: new Date(args.date).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    platforms: {
      'darwin-aarch64': mac,
      'darwin-x86_64': mac,
      'windows-x86_64': { url: folder + encodeURIComponent(basename(args.windows.file)), signature: args.windows.signature.trim() },
    },
  };
}

/** Throws at the first platform the app would refuse; `dir` holds the files the URLs name. */
export function checkManifest(manifest: UpdateManifest, dir: string, publicKey: string): void {
  if (!VERSION.test(manifest.version)) throw new Error(`not a release version: ${manifest.version}`);
  if (Number.isNaN(Date.parse(manifest.pub_date))) throw new Error(`pub_date is not a date: ${manifest.pub_date}`);
  for (const platform of PLATFORMS) {
    const entry = manifest.platforms?.[platform];
    if (!entry) throw new Error(`${platform} is missing`);
    const url = new URL(entry.url);
    const folder = `/download/v${manifest.version}/`;
    // Decoded first: an encoded slash must not lead out of the folder.
    const name = url.pathname.startsWith(folder) ? decodeURIComponent(url.pathname.slice(folder.length)) : '';
    if (url.protocol !== 'https:' || !name || /[/\\]/.test(name) || name === '..') {
      throw new Error(`${platform}: ${entry.url} is not in an https ${folder}`);
    }
    const file = join(dir, name);
    if (!existsSync(file)) throw new Error(`${platform}: ${file} is not there`);
    let trusted: string;
    try {
      trusted = verifySignature(readFileSync(file), entry.signature, publicKey);
    } catch (err) {
      throw new Error(`${platform}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const signed = signedVersion(trusted);
    if (signed !== manifest.version) throw new Error(`${platform}: signed for version ${signed ?? 'none'}, not ${manifest.version}`);
  }
}

export function trustedPublicKey(config: string): string {
  const conf = JSON.parse(readFileSync(config, 'utf8')) as { plugins?: { updater?: { pubkey?: unknown } } };
  const key = conf.plugins?.updater?.pubkey;
  if (typeof key !== 'string' || !key.trim()) throw new Error(`${config} has no plugins.updater.pubkey`);
  parsePublicKey(key);
  return key.trim();
}

function run(argv: string[]): void {
  const [command, ...rest] = argv;
  const { values: v } = parseArgs({
    args: rest,
    options: {
      config: { type: 'string' },
      version: { type: 'string' },
      base: { type: 'string' },
      mac: { type: 'string' },
      windows: { type: 'string' },
      out: { type: 'string' },
      date: { type: 'string' },
      manifest: { type: 'string' },
      dir: { type: 'string' },
      'pubkey-file': { type: 'string' },
    },
  });
  const need = (name: keyof typeof v): string => {
    const value = v[name];
    if (!value) throw new UsageError(`--${name} is required`);
    return value;
  };
  switch (command) {
    case 'pubkey':
      console.log(trustedPublicKey(need('config')));
      return;
    case 'write': {
      const sig = (file: string) => readFileSync(`${file}.sig`, 'utf8');
      const mac = need('mac');
      const windows = need('windows');
      const manifest = buildManifest({
        version: need('version'),
        base: need('base'),
        date: v.date ?? new Date().toISOString(),
        mac: { file: mac, signature: sig(mac) },
        windows: { file: windows, signature: sig(windows) },
      });
      writeFileSync(need('out'), `${JSON.stringify(manifest, null, 2)}\n`);
      return;
    }
    case 'check': {
      const manifest = JSON.parse(readFileSync(need('manifest'), 'utf8')) as UpdateManifest;
      checkManifest(manifest, need('dir'), readFileSync(need('pubkey-file'), 'utf8').trim());
      console.log(`desktop-update.json ${manifest.version}: ${PLATFORMS.join(', ')} signed and in place`);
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
    console.error(`updater-manifest: ${err instanceof Error ? err.message : String(err)}`);
    if (err instanceof UsageError) console.error(USAGE);
    process.exitCode = err instanceof UsageError ? 2 : 1;
  }
}
