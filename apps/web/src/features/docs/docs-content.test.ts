import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = join(process.cwd(), 'content/docs');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [relative(ROOT, path)];
  });
}

const files = walk(ROOT);
const pages = files.filter((file) => file.endsWith('.mdx'));
const isEnglish = (file: string) => /\.en\.(mdx|json)$/.test(file);
const englishOf = (file: string) => file.replace(/\.(mdx|json)$/, '.en.$1');
const vietnameseOf = (file: string) => file.replace(/\.en\.(mdx|json)$/, '.$1');

/** The frontmatter's simple `key: value` lines. */
function frontmatter(source: string): Record<string, string> {
  const block = /^---\n([\s\S]*?)\n---/.exec(source)?.[1] ?? '';
  return Object.fromEntries(
    block.split('\n').flatMap((line) => {
      const [, key, value] = /^(\w+):\s*(.*)$/.exec(line) ?? [];
      return key ? [[key, (value ?? '').replace(/^['"]|['"]$/g, '')]] : [];
    }),
  );
}

describe('the guides content', () => {
  it('has pages', () => {
    expect(pages.length).toBeGreaterThan(5);
  });

  it('gives every page and sidebar file both a Vietnamese and an English version', () => {
    const translatable = files.filter((file) => /\.(mdx|json)$/.test(file));
    const missing = translatable.flatMap((file) => {
      const pair = isEnglish(file) ? vietnameseOf(file) : englishOf(file);
      return files.includes(pair) ? [] : [pair];
    });
    expect(missing).toEqual([]);
  });

  it.each(pages)('titles and describes %s', (file) => {
    const data = frontmatter(readFileSync(join(ROOT, file), 'utf8'));
    expect(data.title?.trim()).toBeTruthy();
    expect(data.description?.trim()).toBeTruthy();
  });

  it('leaves out the running details', () => {
    const forbidden = /\bhub\b|keychain|deepseek|kimi|opencode|openai|anthropic|claude|gemini|GOMFEED_/i;
    const hits = files.filter((file) => forbidden.test(readFileSync(join(ROOT, file), 'utf8')));
    expect(hits).toEqual([]);
  });
});
