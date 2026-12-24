#!/usr/bin/env node
/**
 * Proves the dependency-cruiser rules still bite: the clean tree must pass, then a set of
 * deliberate violations is written into the tree, every rule must report at least one of them,
 * and the fixtures are always removed again. Run from the repository root: `pnpm boundaries:check`.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');
const CONFIG = path.join(root, '.dependency-cruiser.cjs');
const TAG = 'boundary-fixture';

/** path (relative to the root) → source. Every file name carries TAG so cleanup is exact. */
const FIXTURES: Record<string, string> = {
  [`apps/hub/src/platform/${TAG}-platform.ts`]: `import '../modules/identity/index.ts';\n`,
  [`apps/hub/src/modules/${TAG}/other-module.ts`]: `import '../identity/access-control.ts';\n`,
  [`apps/hub/src/${TAG}-root.ts`]: `import './modules/identity/schema.ts';\n`,
  [`apps/hub/src/modules/identity/domain/${TAG}-domain.ts`]: `import 'pg';\nimport 'drizzle-orm';\nimport '@nestjs/common';\n`,
  [`apps/agent/src/${TAG}-agent.ts`]: `import '../../hub/src/platform/logger.ts';\n`,
  [`apps/agent/src/${TAG}-agent-contracts.ts`]: `import '@gomfeed/contracts';\n`,
  [`packages/contracts/src/${TAG}-contracts-entry.ts`]: `import './${TAG}-contracts-dep.ts';\n`,
  [`packages/contracts/src/${TAG}-contracts-dep.ts`]: `import './api/common.ts';\n`,
  [`apps/hub/src/platform/${TAG}-hub-agent.ts`]: `import '../../../agent/src/${TAG}-agent.ts';\n`,
  [`apps/hub/src/modules/identity/adapters/${TAG}-system.ts`]: `import '../../../platform/db/with-system.ts';\n`,
  // A file named like an allowed one, but not it: the allow-list matches whole paths.
  [`apps/hub/src/modules/identity/${TAG}-system-admin-reads.ts`]: `import '../../platform/db/with-system.ts';\n`,
  [`apps/hub/src/modules/collect/app/${TAG}-pool.ts`]: `import '../../../platform/db/with-pool.ts';\n`,
  [`apps/web/${TAG}/web.ts`]: `import '../../hub/src/platform/logger.ts';\n`,
  [`apps/site/${TAG}/site.ts`]: `import '../../web/src/lib/utils.ts';\n`,
  // The app's test fixtures are its own; the demo has made-up data that is checked for real names.
  [`apps/demo/${TAG}/demo.ts`]: `import '../../web/src/test/fixtures/workspace.ts';\n`,
  [`packages/web-kit/${TAG}/kit.ts`]: `import '../../../apps/demo/src/routes.ts';\n`,
  [`apps/hub/src/${TAG}-cli.ts`]: `import './platform/${TAG}-cli-dep.ts';\n`,
  [`apps/hub/src/platform/${TAG}-cli-dep.ts`]: `import '@nestjs/common';\n`,
  [`apps/hub/src/modules/identity/adapters/http/${TAG}-controller.ts`]: `import '../../../../platform/nest/db-tokens.ts';\nimport '../../../../platform/db/pool.ts';\n`,
  [`apps/hub/src/platform/${TAG}-banned.ts`]: `import 'nestjs-cls';\nimport '@nestjs/swagger';\n`,
  [`apps/hub/src/platform/${TAG}-unresolvable.ts`]: `import './${TAG}-missing.ts';\n`,
};

const RULES = [
  'platform-not-modules',
  'module-via-index-only',
  'root-via-index-only',
  'domain-is-pure',
  'agent-not-hub',
  'hub-not-agent',
  'agent-contracts-subpath',
  'agent-contracts-without-api',
  'with-system-allow-list',
  'with-pool-allow-list',
  'web-only-contracts',
  'site-only-web-kit',
  'demo-only-web',
  'demo-is-a-leaf',
  'cli-without-nest',
  'controller-no-db',
  'banned-packages',
  'not-to-unresolvable',
];

async function cruise(config: string): Promise<{ code: number; output: string }> {
  try {
    const { stdout, stderr } = await run('pnpm', ['exec', 'depcruise', 'apps', 'packages', '--config', config, '--output-type', 'err'], {
      cwd: root,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { code: 0, output: stdout + stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof e.code === 'number' ? e.code : 1, output: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

/** Directories this script created, removed whole on cleanup. */
const createdDirs: string[] = [];

async function writeFixtures(): Promise<void> {
  for (const [file, source] of Object.entries(FIXTURES)) {
    const abs = path.join(root, file);
    let dir = path.dirname(abs);
    const missing: string[] = [];
    while (!existsSync(dir)) {
      missing.push(dir);
      dir = path.dirname(dir);
    }
    if (missing.length) createdDirs.push(missing.at(-1)!);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, source);
  }
}

async function removeFixtures(): Promise<void> {
  for (const file of Object.keys(FIXTURES)) await rm(path.join(root, file), { force: true });
  for (const dir of [`apps/hub/src/modules/${TAG}`, `apps/web/${TAG}`]) await rm(path.join(root, dir), { recursive: true, force: true });
  for (const dir of createdDirs) await rm(dir, { recursive: true, force: true });
}

let failed = false;
const clean = await cruise(CONFIG);
if (clean.code !== 0) {
  console.error(`clean tree: depcruise exited ${clean.code}\n${clean.output}`);
  process.exit(1);
}
console.log('clean tree: no violations');

// The CLI rule is anchored at apps/hub/src/cli.ts and the contracts rule at src/agent.ts; the probe
// config also starts them at fixture entries, so reachability through an intermediate file is
// exercised without editing the real entry points.
const probeDir = await mkdtemp(path.join(tmpdir(), 'boundary-check-'));
const probeConfig = path.join(probeDir, 'probe.cjs');
await writeFile(
  probeConfig,
  `const base = require(${JSON.stringify(CONFIG)});
module.exports = {
  ...base,
  forbidden: base.forbidden.map((rule) =>
    rule.name === 'cli-without-nest' ? { ...rule, from: { path: '^apps/hub/src/(cli|${TAG}-cli)\\\\.ts$' } }
    : rule.name === 'agent-contracts-without-api' ? { ...rule, from: { path: '^packages/contracts/src/(agent|${TAG}-contracts-entry)\\\\.ts$' } }
    : rule,
  ),
};
`,
);

try {
  await writeFixtures();
  const dirty = await cruise(probeConfig);
  if (dirty.code === 0) {
    console.error('violations: depcruise exited 0');
    failed = true;
  }
  for (const rule of RULES) {
    const hit = dirty.output.split('\n').some((line) => line.includes(rule) && line.includes(TAG));
    console.log(`${hit ? 'caught ' : 'MISSED '} ${rule}`);
    if (!hit) failed = true;
  }
  const lookAlike = dirty.output.split('\n').some((line) => line.includes('with-system-allow-list') && line.includes(`${TAG}-system-admin-reads.ts`));
  console.log(`${lookAlike ? 'caught ' : 'MISSED '} with-system-allow-list (look-alike of an allowed file)`);
  if (!lookAlike) failed = true;
  if (failed) console.error(dirty.output);
} finally {
  await removeFixtures();
  await rm(probeDir, { recursive: true, force: true });
}

process.exit(failed ? 1 : 0);
