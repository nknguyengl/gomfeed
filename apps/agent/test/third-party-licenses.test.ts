// THIRD_PARTY_LICENSES.txt: every component with its license files, each distinct text written once.
import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bundledPackageDirs, licenseTexts, npmComponent, renderLicenses, type Component } from '../scripts/third-party-licenses.ts';
import { tempDir } from './helpers.ts';

describe('third-party licenses', () => {
  it('finds the package directory of each bundled input, skipping workspace sources', () => {
    const inputs = [
      '../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/core.js',
      '../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/index.js',
      'node_modules/@scope/pkg/lib/a.js',
      '../../packages/contracts/src/agent.ts',
      'src/main.ts',
    ];
    const cwd = join('/repo', 'apps', 'agent');
    expect(bundledPackageDirs(inputs, cwd)).toEqual([join(cwd, 'node_modules/@scope/pkg'), join(cwd, '../../node_modules/.pnpm/zod@4.6.7/node_modules/zod')]);
  });

  it('reads every license file of a package, and fails on a package that ships none', () => {
    const { dir, cleanup } = tempDir();
    try {
      writeFileSync(join(dir, 'package.json'), '{"name":"left-pad","version":"1.3.0","license":"WTFPL OR MIT"}');
      writeFileSync(join(dir, 'LICENSE-MIT'), 'MIT text\r\n');
      writeFileSync(join(dir, 'COPYING'), 'copying text\n');
      writeFileSync(join(dir, 'licensed.js'), 'not a license\n');
      expect(npmComponent('g', dir)).toEqual({
        group: 'g',
        name: 'left-pad',
        version: '1.3.0',
        license: 'WTFPL OR MIT',
        texts: [
          { file: 'COPYING', text: 'copying text' },
          { file: 'LICENSE-MIT', text: 'MIT text' },
        ],
      });
      const bare = join(dir, 'bare');
      mkdirSync(bare);
      expect(() => licenseTexts(bare, 'crate bare 0.1.0')).toThrow(/crate bare 0\.1\.0 ships no license file/);
    } finally {
      cleanup();
    }
  });

  it('lists components by group and name and writes a shared text once', () => {
    const apache = { file: 'LICENSE-APACHE', text: 'Apache License 2.0' };
    const components: Component[] = [
      { group: 'Rust', name: 'sha2', version: '0.10.9', license: 'MIT OR Apache-2.0', texts: [apache, { file: 'LICENSE-MIT', text: 'Copyright RustCrypto' }] },
      { group: 'Rust', name: 'digest', version: '0.10.7', license: 'MIT OR Apache-2.0', texts: [apache] },
    ];
    const out = renderLicenses('Licenses', components);
    expect(out).toContain('digest 0.10.7  (MIT OR Apache-2.0)\n  [1] LICENSE-APACHE\nsha2 0.10.9  (MIT OR Apache-2.0)\n  [1] LICENSE-APACHE, [2] LICENSE-MIT');
    expect(out.split('Apache License 2.0').length - 1).toBe(1);
    expect(out.endsWith('[2]\n\nCopyright RustCrypto\n')).toBe(true);
  });
});
