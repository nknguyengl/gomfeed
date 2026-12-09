// Builds THIRD_PARTY_LICENSES.txt for a version tree: the full license text and copyright notice of every
// third-party component an installer or update carries. MIT, BSD and Apache-2.0 all require that text to
// travel with the copies, so a component without a license file fails the build instead of shipping bare.
//
// The components are: the npm packages bundled into agent.mjs and command-host.mjs, the OpenCLI code adapted
// into the browser commands, the Rust crates linked into the launcher (normal dependencies, on every target), and the Node.js runtime.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface Component {
  group: string;
  name: string;
  version: string;
  license: string;
  /** File name and content of each license file the component ships. */
  texts: { file: string; text: string }[];
}

const LICENSE_FILE = /^(licen[cs]e|copying|notice|unlicense)([-._].*)?$/i;

/** The license files found directly in `dir`, sorted by name. Fails when there is none. */
export function licenseTexts(dir: string, what: string): { file: string; text: string }[] {
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && LICENSE_FILE.test(e.name))
    .map((e) => e.name)
    .sort();
  if (files.length === 0) throw new Error(`${what} ships no license file in ${dir}`);
  return files.map((file) => ({ file, text: readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n').trimEnd() }));
}

/** An npm package directory as a component. */
export function npmComponent(group: string, dir: string): Component {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name: string; version: string; license?: string };
  return { group, name: pkg.name, version: pkg.version, license: pkg.license ?? 'see the license file', texts: licenseTexts(dir, `${pkg.name} ${pkg.version}`) };
}

/**
 * The package directories esbuild took files from, given the bundle's input paths: the part up to the
 * last `node_modules/<name>` or `node_modules/@scope/<name>`. Workspace sources are this repo's own code.
 */
export function bundledPackageDirs(inputs: readonly string[], cwd: string): string[] {
  const dirs = new Set<string>();
  for (const input of inputs) {
    const m = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input.replace(/\\/g, '/'));
    if (m) dirs.add(join(cwd, m[1]!));
  }
  return [...dirs].sort();
}

interface CargoMetadata {
  packages: { id: string; name: string; version: string; license: string | null; manifest_path: string }[];
  resolve: { root: string; nodes: { id: string; deps: { pkg: string; dep_kinds: { kind: string | null }[] }[] }[] };
}

/** The crates linked into the launcher on any target: every normal dependency reachable from the root. */
export function crateComponents(cargoManifest: string): Component[] {
  const r = spawnSync('cargo', ['metadata', '--locked', '--format-version', '1', '--manifest-path', cargoManifest], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`cargo metadata: ${r.error.message} (a Rust toolchain is needed to list the launcher's crates)`);
  if (r.status !== 0) throw new Error(`cargo metadata exited with ${r.status}: ${r.stderr.trim()}`);
  const meta = JSON.parse(r.stdout) as CargoMetadata;
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  const queue = [meta.resolve.root];
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const dep of nodes.get(id)?.deps ?? []) if (dep.dep_kinds.some((k) => k.kind === null)) queue.push(dep.pkg);
  }
  seen.delete(meta.resolve.root);
  return meta.packages
    .filter((p) => seen.has(p.id))
    .map((p) => ({ group: 'Rust crates linked into the launcher', name: p.name, version: p.version, license: p.license ?? 'see the license file', texts: licenseTexts(dirname(p.manifest_path), `crate ${p.name} ${p.version}`) }));
}

const sortKey = (c: Component) => `${c.group}\0${c.name}\0${c.version}`;

/** The file: an index of components, then each distinct license text once, numbered. */
export function renderLicenses(title: string, components: readonly Component[]): string {
  const sorted = [...components].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  const textIds = new Map<string, number>();
  const texts: string[] = [];
  const refs = sorted.map((c) =>
    c.texts.map((t) => {
      const key = createHash('sha256').update(t.text).digest('hex');
      let id = textIds.get(key);
      if (id === undefined) {
        id = texts.length + 1;
        textIds.set(key, id);
        texts.push(t.text);
      }
      return `[${id}] ${t.file}`;
    }),
  );
  const out: string[] = [title, '='.repeat(title.length), '', 'Each component is listed with its license and the license files it ships; the texts follow, each once.', ''];
  let group = '';
  sorted.forEach((c, i) => {
    if (c.group !== group) {
      group = c.group;
      out.push('', group, '-'.repeat(group.length), '');
    }
    out.push(`${c.name} ${c.version}  (${c.license})`, `  ${refs[i]!.join(', ')}`);
  });
  texts.forEach((text, i) => out.push('', '', `${'#'.repeat(72)}`, `[${i + 1}]`, '', text));
  return `${out.join('\n')}\n`;
}

/** The folder holding the project's own LICENSE and NOTICE: the repository root. */
export function ownLicenseDir(repoDir: string): string {
  if (existsSync(join(repoDir, 'LICENSE')) && existsSync(join(repoDir, 'NOTICE'))) return repoDir;
  throw new Error(`no LICENSE and NOTICE in ${repoDir}`);
}
