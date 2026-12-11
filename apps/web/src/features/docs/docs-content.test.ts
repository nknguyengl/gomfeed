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

/** Every link target in a page's Markdown, `[text](target "title")`, without the title. */
const linkTargets = (source: string) => [...source.matchAll(/\]\(\s*<?([^)\s>]+)/g)].map((match) => match[1] ?? '');

/**
 * The same pages are served by every self-hosted install (any address, the language from a cookie)
 * and by gomfeed.com (the language in the path). A link to the guides or to the install scripts
 * works on both, each host serving its own copy; any other address must be written out in full,
 * since `/sign-up` exists only on an install.
 */
const worksOnEveryHost = (target: string) =>
  target.startsWith('#') ||
  /^\/docs(\/|#|$)/.test(target) ||
  /^\/install\.(sh|ps1)$/.test(target) ||
  target.startsWith('https://');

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

  it.each(pages)('links from %s only to the guides or to a full https address', (file) => {
    const targets = linkTargets(readFileSync(join(ROOT, file), 'utf8'));
    expect(targets.filter((target) => !worksOnEveryHost(target))).toEqual([]);
  });

  it('reads link targets, titles and all', () => {
    expect(linkTargets('See [leads](/docs/leads#approve) and [site](https://gomfeed.com "Home") or [up](/sign-up).')).toEqual([
      '/docs/leads#approve',
      'https://gomfeed.com',
      '/sign-up',
    ]);
    expect(['/docs', '/docs/faq', '#top', '/install.ps1', 'https://gomfeed.com/download/'].every(worksOnEveryHost)).toBe(true);
    expect(['/sign-up', '/install.ps1x', '/download/', '/docsearch', 'http://gomfeed.com', 'faq.mdx'].some(worksOnEveryHost)).toBe(false);
  });

  it('leaves out the running details', () => {
    const forbidden = /\bhub\b|keychain|deepseek|kimi|opencode|openai|anthropic|claude|gemini|GOMFEED_/i;
    const hits = files.filter((file) => forbidden.test(readFileSync(join(ROOT, file), 'utf8')));
    expect(hits).toEqual([]);
  });
});
