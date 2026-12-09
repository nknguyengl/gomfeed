import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';

const run = promisify(execFile);
const hubDir = path.resolve(import.meta.dirname, '../..');
const require = createRequire(path.join(hubDir, 'package.json'));
const out = mkdtempSync(path.join(tmpdir(), 'hub-build-assets-'));

// Windows keeps file handles open briefly after the swc child exits, so cleanup retries instead of failing on ENOTEMPTY/EBUSY.
afterAll(() => rmSync(out, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

/** The `build` script's swc flags, applied to the leads module only (the prompts are read at run time). */
function buildArgs(): string[] {
  const script = (JSON.parse(readFileSync(path.join(hubDir, 'package.json'), 'utf8')) as { scripts: { build: string } }).scripts.build;
  const [command, source, outFlag, , ...flags] = script.split(/\s+/);
  expect([command, source, outFlag]).toEqual(['swc', 'src', '-d']);
  return ['src/modules/leads', '-d', out, ...flags];
}

describe('hub build', () => {
  it('ships the lead prompt templates next to the compiled code', async () => {
    const swcBin = path.join(path.dirname(require.resolve('@swc/cli/package.json')), 'bin/swc.js');
    await run(process.execPath, [swcBin, ...buildArgs()], { cwd: hubDir, timeout: 60_000 });
    expect(existsSync(path.join(out, 'modules/leads/app/lead-prompts.js'))).toBe(true);
    for (const version of ['detect@v1', 'score@v1', 'draft@v1', 'draft@v2']) {
      const shipped = path.join(out, 'modules/leads/prompts', `${version}.md`);
      expect(existsSync(shipped), shipped).toBe(true);
      expect(readFileSync(shipped, 'utf8')).toBe(readFileSync(path.join(hubDir, 'src/modules/leads/prompts', `${version}.md`), 'utf8'));
    }
  }, 90_000); // a real swc build; slow on Windows runners
});
