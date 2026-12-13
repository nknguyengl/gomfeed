// packaging/install/install.sh and install.ps1, run against releases served from this process. The
// archives hold a stand-in `gomfeed` that records the daemon commands it is given; the launcher and the
// version tree are checked by the release workflow's smoke job, which runs the scripts on real builds.
import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { createArchive } from '../scripts/release-manifest.ts';
import { createZip, userArchiveName } from '../scripts/user-archive.ts';
import { tempDir } from './helpers.ts';

const INSTALL_DIR = resolve(import.meta.dirname, '..', '..', '..', 'packaging', 'install');
const cleanups: (() => unknown)[] = [];
// A made-up project key: the scripts only check that one was built in.
const STATS_KEY = 'phc_test_key_0123'; // gitleaks:allow
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function scratch(): string {
  const { dir, cleanup } = tempDir('gomfeed-install-');
  cleanups.push(cleanup);
  return dir;
}

/** Serves `files` (URL path -> bytes) on 127.0.0.1 and returns the base URL. */
async function serve(files: Map<string, Buffer>): Promise<string> {
  const server: Server = createServer((req, res) => {
    const body = files.get(new URL(req.url ?? '/', 'http://x').pathname);
    if (!body) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-length': body.length }).end(body);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  cleanups.push(() => new Promise((ok) => server.close(ok)));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/releases`;
}

/** Publishes `archives` (version -> bytes) as GitHub-style releases; the last is the latest. */
function releases(platform: 'darwin-arm64' | 'darwin-x64' | 'win32-x64', archives: [string, Buffer][], tamper?: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  for (const [i, [version, bytes]] of archives.entries()) {
    const name = userArchiveName(version, platform);
    const sums = Buffer.from(`${version === tamper ? '0'.repeat(64) : sha256(bytes)}  ${name}\n`);
    const dirs = [`/releases/download/v${version}`, ...(i === archives.length - 1 ? ['/releases/latest/download'] : [])];
    for (const d of dirs) {
      files.set(`${d}/SHA256SUMS.txt`, sums);
      files.set(`${d}/${name}`, bytes);
    }
  }
  return files;
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv, input?: string): Promise<{ code: number | null; out: string }> {
  return new Promise((ok, fail) => {
    const child = spawn(cmd, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', fail);
    child.on('close', (code) => ok({ code, out }));
    child.stdin.end(input ?? '');
  });
}

describe('the install scripts', () => {
  it('download from the release host by default and link to the guides on gomfeed.com', () => {
    const sh = readFileSync(join(INSTALL_DIR, 'install.sh'), 'utf8');
    const ps1 = readFileSync(join(INSTALL_DIR, 'install.ps1'), 'utf8');
    expect(sh).toContain("DEFAULT_DOWNLOAD_URL='https://releases.gomfeed.com'");
    expect(ps1).toContain("} else { 'https://releases.gomfeed.com' }");
    expect(sh).toContain("DOCS_URL='https://gomfeed.com/en/docs/developers/agent#run-from-source'");
    for (const text of [sh, ps1]) expect(text).not.toContain('gomfeed/releases');
  });
});

describe.runIf(process.platform === 'darwin')('install.sh', () => {
  const platform = process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64';

  // A stand-in for the install root. Its `gomfeed` reads the daemon status from $FAKE_STATUS and appends
  // every daemon command to $FAKE_LOG.
  function archive(dir: string, version: string, extra?: (root: string) => void): Buffer {
    const root = join(dir, `root-${version}`);
    mkdirSync(join(root, 'versions', version), { recursive: true });
    writeFileSync(join(root, 'launcher'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(
      join(root, 'gomfeed'),
      `#!/bin/sh
case "$1" in
  --version) echo "gomfeed ${version}" ;;
  daemon)
    if [ "$2" = status ]; then cat "$FAKE_STATUS" 2>/dev/null; else echo "${version} daemon $2" >>"$FAKE_LOG"; fi ;;
esac
`,
      { mode: 0o755 },
    );
    writeFileSync(join(root, 'current'), `${version}\n`);
    writeFileSync(join(root, 'versions', version, 'manifest.sig'), 'sig\n');
    extra?.(root);
    return createArchive(root);
  }

  // A `curl` that answers the install statistics itself, appending each body it would send to $FAKE_STATS
  // and exiting with $FAKE_STATS_EXIT, and hands every download to the real one.
  const FAKE_CURL = `#!/bin/sh
prev=''; body=''; stats=0
for a in "$@"; do
  [ "$prev" = --data-binary ] && body=$a
  case $a in https://eu.i.posthog.com/*) stats=1 ;; esac
  prev=$a
done
if [ "$stats" = 1 ]; then printf '%s\n' "$body" >>"$FAKE_STATS"; exit "\${FAKE_STATS_EXIT:-0}"; fi
exec /usr/bin/curl "$@"
`;

  /** `key` stands for the one gomfeed.com's build puts in place of the placeholder. */
  async function setup(archives: [string, Buffer][], tamper?: string, key?: string) {
    const dir = scratch();
    const home = join(dir, 'home');
    mkdirSync(home);
    const bin = join(dir, 'fake-bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'curl'), FAKE_CURL, { mode: 0o755 });
    const base = await serve(releases(platform, archives, tamper));
    const env = {
      HOME: home,
      PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      GOMFEED_DOWNLOAD_URL: base,
      FAKE_LOG: join(dir, 'daemon.log'),
      FAKE_STATUS: join(dir, 'status'),
      FAKE_STATS: join(dir, 'stats.log'),
    };
    const data = join(home, 'Library', 'Application Support', 'gomfeed-agent');
    const app = join(data, 'app');
    const script = readFileSync(join(INSTALL_DIR, 'install.sh'), 'utf8');
    const text = key ? script.replace("'__GOMFEED_POSTHOG_KEY__'", `'${key}'`) : script;
    const sh = (extra: NodeJS.ProcessEnv = {}, ...args: string[]) => run('/bin/sh', ['-s', '--', ...args], { ...env, ...extra }, text);
    /** The bodies sent to PostHog so far, parsed. */
    const sent = (): Record<string, unknown>[] =>
      existsSync(env.FAKE_STATS)
        ? readFileSync(env.FAKE_STATS, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as Record<string, unknown>)
        : [];
    return { dir, home, env, data, app, sh, sent, link: join(home, '.local', 'bin', 'gomfeed') };
  }

  it('installs the latest release for this user, then upgrades only when the version changes', async () => {
    const dir = scratch();
    const t = await setup([
      ['1.2.0', archive(dir, '1.2.0')],
      ['1.3.0', archive(dir, '1.3.0')],
    ]);

    const first = await t.sh();
    expect(first.code, first.out).toBe(0);
    expect(first.out).toContain('installed gomfeed 1.3.0');
    expect(first.out).toContain('next: gomfeed setup');
    expect(readFileSync(join(t.app, 'current'), 'utf8')).toBe('1.3.0\n');
    expect(readlinkSync(t.link)).toBe(join(t.app, 'gomfeed'));
    // With no startup file yet only ~/.zshrc is written: a new ~/.bash_profile would hide ~/.profile from bash.
    expect(readFileSync(join(t.home, '.zshrc'), 'utf8')).toBe(`\n# Added by Gomfeed installer\nexport PATH="${join(t.home, '.local', 'bin')}:$PATH"\n`);
    expect(existsSync(join(t.home, '.bash_profile'))).toBe(false);
    expect(existsSync(t.env.FAKE_LOG)).toBe(false); // no service set up: nothing stopped or started

    const again = await t.sh();
    expect(again.code, again.out).toBe(0);
    expect(again.out).toContain('gomfeed 1.3.0 is already installed');
    expect(readFileSync(join(t.home, '.zshrc'), 'utf8').match(/Gomfeed installer/g)).toHaveLength(1);

    // A running service finishes its job, then starts again from the new version.
    writeFileSync(t.env.FAKE_STATUS, 'daemon     running\nautostart  on (starts at login)\n');
    const other = await t.sh({ GOMFEED_VERSION: '1.2.0' });
    expect(other.code, other.out).toBe(0);
    expect(other.out).toContain('upgraded gomfeed 1.3.0 -> 1.2.0');
    expect(readFileSync(join(t.app, 'current'), 'utf8')).toBe('1.2.0\n');
    expect(readFileSync(t.env.FAKE_LOG, 'utf8')).toBe('1.3.0 daemon stop\n1.2.0 daemon start\n');
    expect(existsSync(`${t.app}.old`) || existsSync(`${t.app}.new`)).toBe(false);
  });

  it('uninstalls everything it added and keeps the data directory', async () => {
    const dir = scratch();
    const t = await setup([['1.2.0', archive(dir, '1.2.0')]]);
    writeFileSync(join(t.home, '.zshrc'), 'export EDITOR=vi\n');
    expect((await t.sh()).code).toBe(0);
    const data = join(t.home, 'Library', 'Application Support', 'gomfeed-agent');
    writeFileSync(join(data, 'config.json'), '{}\n');
    writeFileSync(t.env.FAKE_STATUS, 'daemon     not running\nautostart  off (starts with `gomfeed daemon start`)\n');

    const r = await t.sh({}, '--uninstall');
    expect(r.code, r.out).toBe(0);
    expect(readFileSync(t.env.FAKE_LOG, 'utf8')).toBe('1.2.0 daemon remove\n');
    expect(existsSync(t.app)).toBe(false);
    expect(() => lstatSync(t.link)).toThrow();
    expect(readFileSync(join(t.home, '.zshrc'), 'utf8')).toBe('export EDITOR=vi\n\n');
    expect(existsSync(join(t.home, '.bash_profile'))).toBe(false);
    expect(readFileSync(join(data, 'config.json'), 'utf8')).toBe('{}\n');
    expect(r.out).toContain(`still in ${data}`);
  });

  it('sends no install count from a copy that kept the placeholder', async () => {
    const dir = scratch();
    const t = await setup([['1.2.0', archive(dir, '1.2.0')]]);
    expect((await t.sh()).code).toBe(0);
    expect((await t.sh({}, '--uninstall')).code).toBe(0);
    expect(t.sent()).toEqual([]);
    expect(existsSync(join(t.data, 'install-id'))).toBe(false);
  });

  it("counts a new install and its removal under one id, and never an upgrade, from gomfeed.com's copy", async () => {
    const dir = scratch();
    const t = await setup(
      [
        ['1.2.0', archive(dir, '1.2.0')],
        ['1.3.0', archive(dir, '1.3.0')],
      ],
      undefined,
      STATS_KEY,
    );
    const first = await t.sh();
    expect(first.code, first.out).toBe(0);
    expect(first.out).toContain('sent an anonymous install count (set DO_NOT_TRACK=1 to skip it)');
    // A first install has no id file yet, and says nothing about it.
    expect(first.out).not.toMatch(/install-id|No such file|cannot open/);
    const id = readFileSync(join(t.data, 'install-id'), 'utf8').trim();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const [installed] = t.sent();
    expect(installed).toMatchObject({ api_key: STATS_KEY, event: 'cli_installed', distinct_id: id });
    expect(installed!.properties).toEqual({
      version: '1.3.0',
      os: 'macos',
      arch: process.arch === 'arm64' ? 'aarch64' : 'x86_64',
      $process_person_profile: false,
      $geoip_disable: true,
    });
    expect(Number.isNaN(Date.parse(String(installed!.timestamp)))).toBe(false);

    expect((await t.sh()).code).toBe(0); // already installed
    expect((await t.sh({ GOMFEED_VERSION: '1.2.0' })).code).toBe(0); // an upgrade, here a downgrade
    expect(t.sent()).toHaveLength(1);

    const gone = await t.sh({}, '--uninstall');
    expect(gone.code, gone.out).toBe(0);
    expect(t.sent()[1]).toMatchObject({ event: 'cli_uninstalled', distinct_id: id, properties: { version: '1.2.0' } });
    // A removal with nothing installed is not one.
    expect((await t.sh({}, '--uninstall')).code).toBe(0);
    expect(t.sent()).toHaveLength(2);
  });

  it('sends nothing when the user opts out, and never fails on a count that cannot be sent', async () => {
    const dir = scratch();
    const t = await setup([['1.2.0', archive(dir, '1.2.0')]], undefined, STATS_KEY);
    const quiet = await t.sh({ DO_NOT_TRACK: '1' });
    expect(quiet.code, quiet.out).toBe(0);
    expect(quiet.out).not.toContain('anonymous install count');
    expect(existsSync(join(t.data, 'install-id'))).toBe(false);
    // Removing an install that was never counted is not counted either.
    expect((await t.sh({}, '--uninstall')).code).toBe(0);
    expect((await t.sh({ GOMFEED_NO_TELEMETRY: 'yes' })).code).toBe(0);
    expect((await t.sh({ GOMFEED_NO_TELEMETRY: 'yes' }, '--uninstall')).code).toBe(0);
    expect(t.sent()).toEqual([]);

    const down = await t.sh({ FAKE_STATS_EXIT: '22' });
    expect(down.code, down.out).toBe(0);
    expect(down.out).toContain('installed gomfeed 1.2.0');
    expect(down.out).not.toContain('anonymous install count');
  });

  it('installs nothing from an archive that fails its checksum, lacks a file or escapes its folder', async () => {
    const dir = scratch();
    const tampered = await setup([['1.2.0', archive(dir, '1.2.0')]], '1.2.0');
    const bad = await tampered.sh();
    expect(bad.code).toBe(1);
    expect(bad.out).toContain('does not match SHA256SUMS.txt');
    expect(existsSync(tampered.app)).toBe(false);

    const missing = await setup([['1.3.0', archive(dir, '1.3.0', (root) => rmSync(join(root, 'versions', '1.3.0', 'manifest.sig')))]]);
    const lacks = await missing.sh();
    expect(lacks.code).toBe(1);
    expect(lacks.out).toContain('has no versions/1.3.0/manifest.sig');
    expect(existsSync(missing.app) || existsSync(`${missing.app}.new`)).toBe(false);

    // bsdtar keeps a `../` member name as given.
    mkdirSync(join(dir, 'up', 'in'), { recursive: true });
    writeFileSync(join(dir, 'up', 'evil'), 'x\n');
    const tgz = join(dir, 'escaping.tar.gz');
    expect((await run('/usr/bin/tar', ['-czf', tgz, '-C', join(dir, 'up', 'in'), '../evil'], {})).code).toBe(0);
    const escaping = await setup([['1.4.0', readFileSync(tgz)]]);
    const out = await escaping.sh();
    expect(out.code).toBe(1);
    expect(out.out).toContain('has paths outside its folder');
    expect(existsSync(join(escaping.home, 'Library', 'Application Support', 'evil'))).toBe(false);

    const plain = await tampered.sh({ GOMFEED_DOWNLOAD_URL: 'http://example.com/releases' });
    expect(plain.code).toBe(1);
    expect(plain.out).toContain('non-https');
    const userinfo = await tampered.sh({ GOMFEED_DOWNLOAD_URL: 'http://localhost:1@example.com/releases' });
    expect(userinfo.code).toBe(1);
    expect(userinfo.out).toContain('non-https');
  });

  it('never replaces a gomfeed in the bin folder that it did not link, and refuses before stopping the agent', async () => {
    const dir = scratch();
    const t = await setup([
      ['1.2.0', archive(dir, '1.2.0')],
      ['1.3.0', archive(dir, '1.3.0')],
    ]);
    expect((await t.sh({ GOMFEED_VERSION: '1.2.0' })).code).toBe(0);
    writeFileSync(t.env.FAKE_STATUS, 'daemon     running\nautostart  on (starts at login)\n');
    rmSync(t.link);
    writeFileSync(t.link, 'someone else\n');
    const r = await t.sh();
    expect(r.code).toBe(1);
    expect(r.out).toContain('is not the link this script made');
    expect(readFileSync(t.link, 'utf8')).toBe('someone else\n');
    expect(existsSync(t.env.FAKE_LOG)).toBe(false); // the running agent was never stopped
    expect(readFileSync(join(t.app, 'current'), 'utf8')).toBe('1.2.0\n');
  });

  it('adds PATH only to the startup files that exist, skips one it cannot write and keeps the agent running', async () => {
    const dir = scratch();
    const t = await setup([
      ['1.2.0', archive(dir, '1.2.0')],
      ['1.3.0', archive(dir, '1.3.0')],
    ]);
    writeFileSync(join(t.home, '.profile'), 'export EDITOR=vi\n');
    expect((await t.sh({ GOMFEED_VERSION: '1.2.0' })).code).toBe(0);
    expect(readFileSync(join(t.home, '.profile'), 'utf8')).toContain('# Added by Gomfeed installer');
    expect(existsSync(join(t.home, '.zshrc')) || existsSync(join(t.home, '.bash_profile'))).toBe(false);

    // A read-only startup file (one nix home-manager links in, say) is not a reason to leave the agent stopped.
    rmSync(join(t.home, '.profile'));
    writeFileSync(join(t.home, '.zshrc'), 'export EDITOR=vi\n', { mode: 0o444 });
    writeFileSync(t.env.FAKE_STATUS, 'daemon     running\nautostart  on (starts at login)\n');
    const r = await t.sh();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('could not write');
    expect(readFileSync(t.env.FAKE_LOG, 'utf8')).toBe('1.2.0 daemon stop\n1.3.0 daemon start\n');
  });
});

describe.runIf(process.platform === 'linux')('install.sh on Linux', () => {
  it('says there is no package yet', async () => {
    const r = await run('/bin/sh', [join(INSTALL_DIR, 'install.sh')], { HOME: '/nonexistent', PATH: '/usr/bin:/bin' });
    expect(r.code).toBe(1);
    expect(r.out).toContain('no gomfeed package for Linux');
  });
});

describe.runIf(process.platform === 'win32')('install.ps1', () => {
  // node.exe stands in for launcher.exe and gomfeed.exe: it runs, and `daemon status` reports no service.
  function zip(dir: string, version: string): Buffer {
    const root = join(dir, `root-${version}`);
    mkdirSync(join(root, 'versions', version), { recursive: true });
    copyFileSync(process.execPath, join(root, 'launcher.exe'));
    copyFileSync(process.execPath, join(root, 'gomfeed.exe'));
    writeFileSync(join(root, 'current'), `${version}\n`);
    writeFileSync(join(root, 'versions', version, 'manifest.sig'), 'sig\n');
    return createZip(root);
  }

  it('installs through `iex`, upgrades, and uninstalls without touching the data folder', async () => {
    const dir = scratch();
    const base = await serve(
      releases('win32-x64', [
        ['1.2.0', zip(dir, '1.2.0')],
        ['1.3.0', zip(dir, '1.3.0')],
      ]),
    );
    const local = join(dir, 'local');
    mkdirSync(local);
    const env = { ...process.env, LOCALAPPDATA: local, GOMFEED_DOWNLOAD_URL: base };
    const app = join(local, 'gomfeed-agent', 'app');
    const script = join(INSTALL_DIR, 'install.ps1');
    const piped = (extra: NodeJS.ProcessEnv = {}) =>
      run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Get-Content -Raw -LiteralPath '${script}' | Invoke-Expression`], { ...env, ...extra });

    try {
      const first = await piped();
      expect(first.code, first.out).toBe(0);
      expect(first.out).toContain('installed gomfeed 1.3.0');
      expect(readFileSync(join(app, 'current'), 'utf8')).toBe('1.3.0\n');
      // The repo's copy keeps the placeholder, so it counts nothing and leaves no id.
      expect(existsSync(join(local, 'gomfeed-agent', 'install-id'))).toBe(false);

      const down = await piped({ GOMFEED_VERSION: '1.2.0' });
      expect(down.code, down.out).toBe(0);
      expect(down.out).toContain('upgraded gomfeed 1.3.0 -> 1.2.0');
      expect(existsSync(`${app}.old`)).toBe(false);

      writeFileSync(join(local, 'gomfeed-agent', 'config.json'), '{}\n');
      const gone = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Uninstall'], env);
      expect(gone.code, gone.out).toBe(0);
      expect(existsSync(app)).toBe(false);
      expect(readFileSync(join(local, 'gomfeed-agent', 'config.json'), 'utf8')).toBe('{}\n');
    } finally {
      // The install added the app folder to the user PATH; the uninstall removes it, and so does this.
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Uninstall'], env);
    }
    // Four PowerShell starts, each a few seconds on a hosted Windows runner.
  }, 120_000);
});
