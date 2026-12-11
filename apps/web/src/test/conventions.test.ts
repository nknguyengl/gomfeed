import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Our own UI code; components/ui and components/reui are generated and kept as shipped.
const SRC = path.resolve(import.meta.dirname, '..');
const SCANNED_DIRS = ['app', 'features', 'components/app'];

function sourceFiles(dir: string, skip: readonly string[] = []): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (skip.includes(full)) return [];
    if (entry.isDirectory()) return sourceFiles(full, skip);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

// Posix separators, so the path checks below read the same on Windows.
const read = (file: string) => ({ file: path.relative(SRC, file).split(path.sep).join('/'), text: readFileSync(file, 'utf8') });

const FILES = SCANNED_DIRS.flatMap((dir) => sourceFiles(path.join(SRC, dir))).map(read);

/** Every shipped source of the app: all of `src` but tests and the test helpers with their fixtures. */
const APP_FILES = sourceFiles(SRC, [path.join(SRC, 'test')]).map(read);

/** `file:line  text` for every line matching the pattern, so a failure points at the culprit. */
function offenders(pattern: RegExp, files = FILES) {
  return files.flatMap(({ file, text }) =>
    text.split('\n').flatMap((line, i) => (pattern.test(line) ? [`${file}:${i + 1}  ${line.trim()}`] : [])),
  );
}

describe('UI code conventions', () => {
  it('scans the app, feature and house component sources', () => {
    expect(FILES.length).toBeGreaterThan(10);
    expect(FILES.some(({ file }) => file.startsWith('features/'))).toBe(true);
    expect(FILES.some(({ file }) => file.startsWith('components/app/'))).toBe(true);
  });

  it('takes colors from the theme tokens, never raw hex', () => {
    // A network's logo keeps its own brand colours; those are not theme colours to retheme.
    const themed = FILES.filter(({ file }) => file !== 'components/app/brand-logo.tsx');
    expect(offenders(/#[0-9a-fA-F]{3,8}\b(?![\w-])/, themed)).toEqual([]);
  });

  it('takes sizes from the spacing scale, never raw px (a min-w-[…px] floor excepted)', () => {
    const rawPx = /\b\d+(\.\d+)?px\b/g;
    const found = FILES.flatMap(({ file, text }) =>
      text.split('\n').flatMap((line, i) => {
        const rest = line.replace(/min-w-\[\d+(\.\d+)?px\]/g, '');
        return rawPx.test(rest) ? [`${file}:${i + 1}  ${line.trim()}`] : [];
      }),
    );
    expect(found).toEqual([]);
  });

  it('avoids the badge variants and link buttons the design system does not use', () => {
    expect(offenders(/primary-light|invert-light|variant="link"/)).toEqual([]);
  });

  it('keeps badges at their one size', () => {
    expect(offenders(/<(Badge|StatusBadge)\b[^>]*\bsize="(xs|sm)"/)).toEqual([]);
  });

  it('takes radii from the radius scale, never an arbitrary rounded-[…] value', () => {
    // ReUI is kept as shipped; everything else, the shadcn primitives included, uses the scale.
    const files = APP_FILES.filter(({ file }) => !file.startsWith('components/reui/'));
    expect(offenders(/rounded(-[a-z]+)?-\[/, files)).toEqual([]);
  });

  it('keeps buttons at the default sizes on screens, small only for table row actions', () => {
    // Row actions inside a DataTable stay compact so rows stay dense; the eye toggle sits inside an input.
    const allowed = new Set([
      'components/app/password-input.tsx',
      'features/accounts/accounts-screen.tsx',
      'features/admin/industries/industry-source-actions.tsx',
      'features/agents/agents-table.tsx',
      'features/outreach/outreach-budgets.tsx',
      'features/settings/llm-providers-table.tsx',
      'features/settings/members-panel.tsx',
      'features/sources/source-actions.tsx',
    ]);
    const small = /<(Button|LinkButton|CopyButton)\b[^>]*?\bsize="(xs|sm|icon-xs|icon-sm)"/g;
    const found = FILES.filter(({ file }) => !allowed.has(file)).flatMap(({ file, text }) =>
      [...text.matchAll(small)].map((m) => `${file}:${text.slice(0, m.index).split('\n').length}`),
    );
    expect(found).toEqual([]);
  });

  it('leaves input and textarea text at its own size, so a phone never zooms on focus', () => {
    // The tag may span lines and hold arrow handlers, so `=>` does not end it.
    const sized =
      /<(Input|Textarea|PasswordInput|SearchInput)\b(?:=>|[^>])*?\bclassName=(?:=>|[^>])*?\btext-(xs|sm|base|lg|\d?xl|body|h1|h2|display|\[)/g;
    const found = FILES.flatMap(({ file, text }) =>
      [...text.matchAll(sized)].map((m) => `${file}:${text.slice(0, m.index).split('\n').length}`),
    );
    expect(found).toEqual([]);
  });

  it('merges classes through @/lib/utils, which knows the house font sizes', () => {
    // `shadcn add` writes `from "cn"`; the stock merger reads text-body or text-h2 as a color.
    const direct = offenders(/from ['"]cn['"]/, APP_FILES).filter((line) => !line.startsWith('lib/utils.ts'));
    expect(direct).toEqual([]);
  });

  it('never ships the test fixtures or the fake fetcher', () => {
    expect(APP_FILES.some(({ file }) => file.startsWith('data/hub/'))).toBe(true);
    expect(offenders(/from ['"](@\/test\/|[^'"]*\/test\/|[^'"]*fixtures)/, APP_FILES)).toEqual([]);
  });

  it('never shows an error\'s own message on screen, only its plain sentence', () => {
    // A form field's message is the schema's, written in the reader's language; strip those first.
    const allowed = new Set([
      // Operators read the hub's own words next to the plain sentence.
      'features/admin/admin-error.ts',
      // The model provider's answer to a key test, read by whoever entered the key.
      'features/settings/llm-providers-table.tsx',
      // An ActionError's message is a sentence the screen built from the catalog.
      'features/sources/source-card.tsx',
    ]);
    const raw = /\.message\}|\berror\??\.message\b/;
    const found = FILES.filter(({ file }) => !allowed.has(file)).flatMap(({ file, text }) =>
      text.split('\n').flatMap((line, i) => {
        const rest = line.replace(/\berrors\.\w+\??\.message\b/g, '');
        return raw.test(rest) ? [`${file}:${i + 1}  ${line.trim()}`] : [];
      }),
    );
    expect(found).toEqual([]);
  });

  it('never appends a code to an error\'s sentence', () => {
    expect(offenders(/\bwithCode\b/, APP_FILES)).toEqual([]);
  });

  // What reads a source is ours to know: the app says how a source is read, never with what.
  it('never names the reader behind a source, in code or in copy', () => {
    const reader = /rsshub|opencli/i;
    expect(offenders(reader, APP_FILES)).toEqual([]);
    const messages = path.resolve(SRC, '..', 'messages');
    const copy = readdirSync(messages).map((name) => read(path.join(messages, name)));
    expect(copy.length).toBeGreaterThan(1);
    expect(offenders(reader, copy)).toEqual([]);
  });
});
