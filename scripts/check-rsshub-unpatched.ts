// The hub runs RSSHub exactly as published: a local patch would silently fork it from upstream route
// fixes, and every RSSHub bump would have to re-apply it. Fail when any pnpm patch targets rsshub.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const problems: string[] = [];

const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { pnpm?: { patchedDependencies?: Record<string, string> } };
for (const name of Object.keys(manifest.pnpm?.patchedDependencies ?? {})) {
  if (/^rsshub(@|$)/.test(name)) problems.push(`package.json pnpm.patchedDependencies patches ${name}`);
}

// pnpm 10 may also keep patchedDependencies in the workspace file.
const workspaceFile = join(root, 'pnpm-workspace.yaml');
if (existsSync(workspaceFile)) {
  let inPatches = false;
  for (const line of readFileSync(workspaceFile, 'utf8').split('\n')) {
    if (/^\S/.test(line)) inPatches = line.startsWith('patchedDependencies:');
    else if (inPatches && /^\s+['"]?rsshub(@|['":])/.test(line)) problems.push(`pnpm-workspace.yaml patchedDependencies: ${line.trim()}`);
  }
}

const patchesDir = join(root, 'patches');
if (existsSync(patchesDir)) {
  for (const file of readdirSync(patchesDir)) {
    if (file.toLowerCase().includes('rsshub')) problems.push(`patches/${file}`);
  }
}

if (problems.length > 0) {
  console.error(`rsshub must not be patched:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log('rsshub is unpatched');
