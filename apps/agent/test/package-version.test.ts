// Release packaging: the Node binary comes only from a listed, matching download (served from 127.0.0.1 here).
import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { ReleaseManifest } from '../src/integrity.ts';
import { fetchNode, nodeArtifact, nodeLicense } from '../scripts/package-version.ts';
import { createArchive } from '../scripts/release-manifest.ts';
import { tempDir } from './helpers.ts';

const SCRIPT = resolve(import.meta.dirname, '..', 'scripts', 'package-version.ts');
const NODE_VERSION = '26.13.1';
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A stand-in for nodejs.org/dist with one darwin tarball, one Windows exe and the linux tarball holding LICENSE. */
async function nodeDist(over: { sums?: (lines: string[]) => string[] } = {}) {
  const { dir, cleanup } = tempDir();
  cleanups.push(cleanup);
  const name = `node-v${NODE_VERSION}-darwin-arm64`;
  mkdirSync(join(dir, 'src', name, 'bin'), { recursive: true });
  writeFileSync(join(dir, 'src', name, 'bin', 'node'), '#!/bin/sh\necho fake node\n', { mode: 0o755 });
  writeFileSync(join(dir, 'src', name, 'README.md'), 'not shipped\n');
  const tarball = createArchive(join(dir, 'src'));
  const linux = `node-v${NODE_VERSION}-linux-x64`;
  mkdirSync(join(dir, 'linux', linux, 'bin'), { recursive: true });
  writeFileSync(join(dir, 'linux', linux, 'LICENSE'), 'Node.js is licensed for use as follows:\r\n\r\nCopyright Node.js contributors.\r\n');
  writeFileSync(join(dir, 'linux', linux, 'bin', 'node'), 'not shipped\n');
  const linuxTarball = createArchive(join(dir, 'linux'));
  const exe = Buffer.from('MZ fake node.exe');
  const lines = [`${sha(tarball)}  ${name}.tar.gz`, `${sha(exe)}  win-x64/node.exe`, `${sha(linuxTarball)}  ${linux}.tar.gz`, `${'0'.repeat(64)}  node-v${NODE_VERSION}.tar.gz`];
  const files = new Map<string, Buffer>([
    [`/dist/v${NODE_VERSION}/SHASUMS256.txt`, Buffer.from(`${(over.sums ?? ((l) => l))(lines).join('\n')}\n`)],
    [`/dist/v${NODE_VERSION}/${name}.tar.gz`, tarball],
    [`/dist/v${NODE_VERSION}/win-x64/node.exe`, exe],
    [`/dist/v${NODE_VERSION}/${linux}.tar.gz`, linuxTarball],
  ]);
  const server = createServer((req, res) => {
    const body = files.get(req.url ?? '');
    if (body) res.writeHead(200).end(body);
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  return { dir, dist: `http://127.0.0.1:${(server.address() as AddressInfo).port}/dist`, files };
}

function runScript(args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.on('exit', (code) => done({ code, out }));
  });
}

describe('package-version', () => {
  it('names the official Node download for each platform', () => {
    expect(nodeArtifact(NODE_VERSION, 'darwin-arm64')).toEqual({ file: `node-v${NODE_VERSION}-darwin-arm64.tar.gz`, binary: 'node', inArchive: `node-v${NODE_VERSION}-darwin-arm64/bin/node` });
    expect(nodeArtifact(NODE_VERSION, 'darwin-x64').file).toBe(`node-v${NODE_VERSION}-darwin-x64.tar.gz`);
    expect(nodeArtifact(NODE_VERSION, 'win32-x64')).toEqual({ file: 'win-x64/node.exe', binary: 'node.exe', inArchive: null });
  });

  it('takes bin/node out of the darwin tarball and node.exe as is, both checked against SHASUMS256.txt', async () => {
    const d = await nodeDist();
    const mac = await fetchNode({ nodeVersion: NODE_VERSION, platform: 'darwin-arm64', targetDir: join(d.dir, 'mac'), dist: d.dist });
    expect(readFileSync(mac, 'utf8')).toContain('fake node');
    expect(readdirSync(join(d.dir, 'mac'))).toEqual(['node']);
    if (process.platform !== 'win32') expect(statSync(mac).mode & 0o111).not.toBe(0);
    const win = await fetchNode({ nodeVersion: NODE_VERSION, platform: 'win32-x64', targetDir: join(d.dir, 'win'), dist: `${d.dist}/` });
    expect(readFileSync(win, 'utf8')).toBe('MZ fake node.exe');
  });

  it('refuses a download whose hash differs, or that SHASUMS256.txt does not list', async () => {
    const tampered = await nodeDist();
    tampered.files.set(`/dist/v${NODE_VERSION}/win-x64/node.exe`, Buffer.from('MZ something else'));
    await expect(fetchNode({ nodeVersion: NODE_VERSION, platform: 'win32-x64', targetDir: join(tampered.dir, 'out'), dist: tampered.dist })).rejects.toThrow(/does not match SHASUMS256/);
    expect(existsSync(join(tampered.dir, 'out', 'node.exe'))).toBe(false);

    const unlisted = await nodeDist({ sums: (l) => l.filter((x) => !x.includes('darwin')) });
    await expect(fetchNode({ nodeVersion: NODE_VERSION, platform: 'darwin-arm64', targetDir: join(unlisted.dir, 'out'), dist: unlisted.dist })).rejects.toThrow(/lists no node-v26\.13\.1-darwin-arm64\.tar\.gz/);
  });

  it('takes the Node LICENSE out of the checked linux tarball, and refuses a tampered one', async () => {
    const d = await nodeDist();
    expect(await nodeLicense({ nodeVersion: NODE_VERSION, dist: d.dist })).toBe('Node.js is licensed for use as follows:\n\nCopyright Node.js contributors.');
    d.files.set(`/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.gz`, Buffer.from('not the tarball'));
    await expect(nodeLicense({ nodeVersion: NODE_VERSION, dist: d.dist })).rejects.toThrow(/does not match SHASUMS256/);
  });

  it('platform: joins the js output and Node into a version tree with an unsigned manifest', async () => {
    const d = await nodeDist();
    const js = join(d.dir, 'agent-js');
    mkdirSync(join(js, 'browser-commands'), { recursive: true });
    writeFileSync(join(js, 'agent.mjs'), 'console.log(1);\n');
    writeFileSync(join(js, 'browser-commands', 'index.js'), '{}\n');
    writeFileSync(join(d.dir, 'node-version.txt'), `${NODE_VERSION}\n`);
    const out = join(d.dir, 'tree', '1.4.0');
    const args = ['platform', '--js', js, '--platform', 'darwin-arm64', '--node-version-file', join(d.dir, 'node-version.txt'), '--out', out, '--node-dist', d.dist];
    const r = await runScript(args);
    expect(r.code, r.out).toBe(0);
    const manifest = ReleaseManifest.parse(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')));
    expect(manifest).toMatchObject({ version: '1.4.0', platform: 'darwin-arm64' });
    expect(Object.keys(manifest.files).sort()).toEqual(['agent.mjs', 'browser-commands/index.js', 'node']);
    expect(existsSync(join(out, 'manifest.sig'))).toBe(false);

    // An existing tree is never mixed into.
    expect((await runScript(args)).code).toBe(1);
    writeFileSync(join(d.dir, 'node-version.txt'), '26\n');
    expect((await runScript([...args.slice(0, -4), '--out', join(d.dir, 'tree', '1.5.0'), '--node-dist', d.dist])).out).toMatch(/one exact version/);
    expect((await runScript(['platform', '--js', js])).code).toBe(2);
  });
});
