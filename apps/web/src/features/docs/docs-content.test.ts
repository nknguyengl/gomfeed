import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import { TECHNICAL_WORD } from '@/test/technical-word';

const ROOT = join(process.cwd(), 'content/docs');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    // Links in the guides use `/`, so a Windows path is compared in the same form.
    return entry.isDirectory() ? walk(path) : [relative(ROOT, path).split(sep).join('/')];
  });
}

const files = walk(ROOT);
const pages = files.filter((file) => file.endsWith('.mdx'));
const isEnglish = (file: string) => /\.en\.(mdx|json)$/.test(file);
const englishOf = (file: string) => file.replace(/\.(mdx|json)$/, '.en.$1');
const vietnameseOf = (file: string) => file.replace(/\.en\.(mdx|json)$/, '.$1');
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
/** The guides for people who use Gomfeed sit at the root; the folders are for whoever runs or builds it. */
const userPages = pages.filter((file) => !file.includes('/'));
const folders = readdirSync(ROOT, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);

/** A page's Markdown without its code: fenced blocks and inline code are not prose. */
const withoutCode = (source: string) => source.replace(/^```[\s\S]*?^```/gm, '').replace(/`[^`\n]*`/g, '');

/**
 * The sentences a guide writes itself: no code, no link targets, and no bold labels, which quote the
 * app's own words exactly (the messages test checks those).
 */
const prose = (source: string) =>
  withoutCode(source)
    .replace(/\]\([^)]*\)/g, ']')
    .replace(/\*\*[^*\n]+\*\*/g, '');

/** The anchor Fumadocs gives a heading without an explicit id (GitHub's rule: lower case, punctuation dropped, spaces to dashes). */
const slugOf = (heading: string) =>
  heading
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');

/** Every heading of a page as `[anchor, explicit]`: `## Heading [#id]` sets the anchor, else it comes from the text. */
function headings(source: string): [string, boolean][] {
  return [...withoutCode(source).matchAll(/^#{2,6}\s+(.+?)\s*$/gm)].map((match) => {
    const text = match[1] ?? '';
    const explicit = /\[#([\w-]+)\]$/.exec(text)?.[1];
    return explicit ? [explicit, true] : [slugOf(text).normalize('NFC'), false];
  });
}

const explicitIds = (file: string) => headings(read(file)).flatMap(([id, explicit]) => (explicit ? [id] : [])).sort();

/** The page file a `/docs/...` path opens, in the language of the page that links to it. */
function pageAt(path: string, english: boolean): string | undefined {
  const slug = path.replace(/^\/docs\/?/, '').replace(/\/$/, '');
  const ext = english ? '.en.mdx' : '.mdx';
  return [slug ? `${slug}${ext}` : `index${ext}`, slug ? `${slug}/index${ext}` : ''].find((file) => file && files.includes(file));
}

/** Link targets that open no page, or no heading on it. */
function brokenLinks(file: string): string[] {
  return linkTargets(read(file)).filter((target) => {
    const [path = '', hash] = target.split('#');
    if (path && !/^\/docs(\/|$)/.test(path)) return false;
    const page = path ? pageAt(path, isEnglish(file)) : file;
    if (!page) return true;
    return hash !== undefined && !headings(read(page)).some(([id]) => id === decodeURIComponent(hash).normalize('NFC'));
  });
}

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

  it('only uses code block languages the site build can colour', () => {
    const known = new Set(['sh', 'powershell', 'text']);
    for (const file of pages) {
      for (const [, language] of read(file).matchAll(/^\s*```(\S+)/gm)) {
        expect(known.has(language ?? ''), `${file}: \`\`\`${language}`).toBe(true);
      }
    }
  });

  it('keeps every front matter value readable as YAML', () => {
    for (const file of pages) {
      const block = /^---\n([\s\S]*?)\n---/.exec(read(file))?.[1] ?? '';
      for (const line of block.split('\n')) {
        const value = /^\w+:\s*(.*)$/.exec(line)?.[1] ?? '';
        // An unquoted value may not hold ": " or " #": YAML reads them as a new key or a comment.
        if (!/^['"]/.test(value)) expect(value, `${file}: ${line}`).not.toMatch(/: | #/);
      }
    }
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

  it.each(pages)('links from %s only to pages and headings that exist', (file) => {
    expect(brokenLinks(file)).toEqual([]);
  });

  it.each(pages.filter((file) => !isEnglish(file)))('gives %s and its English page the same heading ids', (file) => {
    expect(explicitIds(englishOf(file))).toEqual(explicitIds(file));
  });

  it('lists every folder in the sidebar in both languages', () => {
    for (const meta of ['meta.json', 'meta.en.json']) {
      const listed = (JSON.parse(read(meta)) as { pages: string[] }).pages;
      expect(folders.filter((folder) => !listed.includes(folder))).toEqual([]);
    }
  });

  it.each(userPages.filter((file) => !isEnglish(file)))('keeps technical words out of the sentences of %s', (file) => {
    const lines = prose(read(file)).split('\n');
    expect(lines.filter((line) => TECHNICAL_WORD.test(line))).toEqual([]);
  });

  it('finds headings and their anchors', () => {
    expect(headings('## Bật **gửi** mail\n```sh\n## not a heading\n```\n### Sao lưu [#backups]')).toEqual([
      ['bật-gửi-mail', false],
      ['backups', true],
    ]);
    expect(slugOf('Chỉnh bài nào được xét là khách tiềm năng?')).toBe('chỉnh-bài-nào-được-xét-là-khách-tiềm-năng');
    expect(slugOf('Install `gomfeed` (advanced)')).toBe('install-gomfeed-advanced');
    expect([pageAt('/docs', false), pageAt('/docs/leads', false), pageAt('/docs/desktop/', true), pageAt('/docs/nope', false)]).toEqual([
      'index.mdx',
      'leads.mdx',
      'desktop/index.en.mdx',
      undefined,
    ]);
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

  it('leaves the running details out of the guides for people who use Gomfeed', () => {
    const forbidden = /\bhub\b|keychain|deepseek|kimi|opencode|openai|anthropic|claude|gemini|GOMFEED_/i;
    const hits = userPages.filter((file) => forbidden.test(read(file)));
    expect(hits).toEqual([]);
  });
});
