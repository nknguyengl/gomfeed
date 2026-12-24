// Puts the exported demo (apps/demo/out) under the site's own export, at out/demo. Run after both are
// built; the site itself never depends on the demo, so `build` stays the site alone.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(import.meta.dirname, '..', 'out');
const DEMO = join(import.meta.dirname, '..', '..', 'demo', 'out');

for (const [dir, how] of [
  [OUT, 'pnpm --filter site build'],
  [DEMO, 'pnpm --filter demo build'],
] as const) {
  if (existsSync(join(dir, 'index.html'))) continue;
  console.error(`${dir} is missing: run \`${how}\` first`);
  process.exit(1);
}

// Whole, not merged: a file the demo no longer has must not stay behind.
rmSync(join(OUT, 'demo'), { recursive: true, force: true });
cpSync(DEMO, join(OUT, 'demo'), { recursive: true });
console.log('out/demo: the demo is in place');
