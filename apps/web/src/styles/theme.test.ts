import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { MOBILE_BREAKPOINT } from '@/hooks/use-mobile';

// The theme lives in @gomfeed/web-kit, shared with the site; the app owns the checks on it.
const theme = readFileSync(path.resolve(import.meta.dirname, '../../../../packages/web-kit/src/styles/theme.css'), 'utf8');

const count = (pattern: RegExp) => theme.match(pattern)?.length ?? 0;

// `shadcn add` writes its own variables into theme.css. These checks fail when it does, so the
// new names can be folded into the token mapping and the CLI block removed.
describe('theme.css', () => {
  it('takes every color from the design tokens, not the CLI palette', () => {
    expect(theme).not.toContain('oklch(');
    expect(theme).not.toContain('var(--color-');
  });

  it('keeps one :root block and one .dark block', () => {
    expect(count(/^:root\s*\{/gm)).toBe(1);
    expect(count(/^\.dark\s*\{/gm)).toBe(1);
  });

  it('imports the animation and shadcn base styles', () => {
    expect(theme).toContain('@import "tw-animate-css";');
    expect(theme).toContain('@import "shadcn/tailwind.css";');
  });

  it('uses the same md breakpoint as useIsMobile', () => {
    expect(theme).toMatch(new RegExp(`--breakpoint-md:\\s*${MOBILE_BREAKPOINT.replace('.', '\\.')};`));
  });
});
