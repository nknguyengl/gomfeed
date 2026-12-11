// @vitest-environment node
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildManifest,
  checkManifest,
  signedVersion,
  trustedPublicKey,
  verifySignature,
  versionFolder,
} from '../scripts/updater-manifest.ts';

// Signed with a throwaway key made only for these tests, by `tauri signer sign --app-version 1.2.3`.
const dir = fileURLToPath(new URL('./fixtures/updater/', import.meta.url));
const MAC = 'Gomfeed-1.2.3-universal.app.tar.gz';
const WIN = 'Gomfeed-Setup-1.2.3-x64.exe';
const read = (name: string) => readFileSync(join(dir, name), 'utf8');
const pubkey = read('fixture.key.pub').trim();

function manifest() {
  return buildManifest({
    version: '1.2.3',
    base: 'https://releases.gomfeed.com/',
    date: '2026-12-11T10:00:00.123Z',
    mac: { file: join(dir, MAC), signature: read(`${MAC}.sig`) },
    windows: { file: join(dir, WIN), signature: read(`${WIN}.sig`) },
  });
}

describe('updater manifest', () => {
  it('points both Mac kinds at the universal app and every file at its own version folder', () => {
    const m = manifest();
    expect(m.version).toBe('1.2.3');
    expect(m.pub_date).toBe('2026-12-11T10:00:00Z');
    expect(m.platforms['darwin-aarch64']).toEqual(m.platforms['darwin-x86_64']);
    expect(m.platforms['darwin-aarch64'].url).toBe(`https://releases.gomfeed.com/download/v1.2.3/${MAC}`);
    expect(m.platforms['windows-x86_64'].url).toBe(`https://releases.gomfeed.com/download/v1.2.3/${WIN}`);
    expect(() => checkManifest(m, dir, pubkey)).not.toThrow();
  });

  it('takes only release versions over https', () => {
    expect(() => buildManifest(argsFor('v1.2'))).toThrow(/not a release version/);
    expect(buildManifest(argsFor('1.2.4-rc.1')).platforms['windows-x86_64'].url).toContain('/download/v1.2.4-rc.1/');
    expect(() => versionFolder('http://releases.gomfeed.com', '1.2.3')).toThrow(/https/);
    expect(versionFolder('https://example.com/r//', '1.2.3')).toBe('https://example.com/r/download/v1.2.3/');
  });

  it('reads the version the file was signed for, the way the app does', () => {
    const trusted = verifySignature(readFileSync(join(dir, MAC)), read(`${MAC}.sig`), pubkey);
    expect(signedVersion(trusted)).toBe('1.2.3');
    expect(signedVersion('timestamp:1\tfile:x')).toBeNull();
  });

  it('refuses a file that is not the one signed', () => {
    expect(() => verifySignature(Buffer.from('something else'), read(`${MAC}.sig`), pubkey)).toThrow(/does not match/);
  });

  it('refuses a signature made by another key', () => {
    const lines = Buffer.from(pubkey, 'base64').toString('utf8').split('\n');
    const raw = Buffer.from(lines[1]!, 'base64');
    raw[2] = raw[2]! ^ 0xff;
    lines[1] = raw.toString('base64');
    const wrongKey = Buffer.from(lines.join('\n')).toString('base64');
    expect(() => verifySignature(readFileSync(join(dir, MAC)), read(`${MAC}.sig`), wrongKey)).toThrow(/not the trusted key/);
  });

  it('refuses a trusted comment that was changed after signing', () => {
    const text = Buffer.from(read(`${MAC}.sig`).trim(), 'base64').toString('utf8');
    const forged = Buffer.from(text.replace('version:1.2.3', 'version:9.9.9')).toString('base64');
    expect(() => verifySignature(readFileSync(join(dir, MAC)), forged, pubkey)).toThrow(/not signed/);
  });

  it('refuses a manifest whose version differs from the signed one', () => {
    const m = manifest();
    m.platforms['windows-x86_64'].signature = read('signed-for-1.2.4.sig');
    // The same Windows file, signed by the same key, but for version 1.2.4.
    expect(() => checkManifest(m, dir, pubkey)).toThrow(/windows-x86_64: signed for version 1\.2\.4, not 1\.2\.3/);
  });

  it('refuses a file that sits outside its version folder', () => {
    const m = manifest();
    m.platforms['darwin-x86_64'] = { ...m.platforms['darwin-x86_64'], url: `https://releases.gomfeed.com/latest/download/${MAC}` };
    expect(() => checkManifest(m, dir, pubkey)).toThrow(/darwin-x86_64: .* is not in an https \/download\/v1\.2\.3\//);
    // An encoded slash leads out of the folder once decoded.
    const up = manifest();
    up.platforms['windows-x86_64'] = { ...up.platforms['windows-x86_64'], url: `https://releases.gomfeed.com/download/v1.2.3/..%2F${MAC}` };
    expect(() => checkManifest(up, dir, pubkey)).toThrow(/windows-x86_64: .* is not in an https/);
  });

  it('reads the key the app trusts from tauri.conf.json', () => {
    const conf = fileURLToPath(new URL('../src-tauri/tauri.conf.json', import.meta.url));
    expect(trustedPublicKey(conf)).toMatch(/^[A-Za-z0-9+/=]+$/);
    const empty = join(mkdtempSync(join(tmpdir(), 'updater-manifest-')), 'tauri.conf.json');
    writeFileSync(empty, '{"plugins":{}}');
    expect(() => trustedPublicKey(empty)).toThrow(/no plugins.updater.pubkey/);
  });
});

function argsFor(version: string) {
  return {
    version,
    base: 'https://releases.gomfeed.com',
    date: '2026-12-11T10:00:00Z',
    mac: { file: MAC, signature: read(`${MAC}.sig`) },
    windows: { file: WIN, signature: read(`${WIN}.sig`) },
  };
}
