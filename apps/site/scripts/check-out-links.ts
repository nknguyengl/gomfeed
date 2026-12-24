// Checks the exported site in out/: every link and asset a page names inside the site must be a
// file the static host serves, and none may lead to the web app (/app, /api, /login, /sign-up),
// which gomfeed.com does not have. The site's own absolute URLs (canonical, alternates, share
// picture) are checked as paths. It also checks what search engines and language models read:
// each page's structured data parses, llms.txt links the front page, the download page and every
// English guide, and each share image is a 1200×630 PNG. Each page names its address in both
// languages and x-default (the Vietnamese page), in its HTML and in the sitemap, shares its own
// language's image, and no two pages of a language share a title. Run after `next build`.
//
// The demo's pages (out/demo, from apps/demo) are one app over sample data, kept out of search: each
// asks not to be indexed and its links are served like the site's, and none of the rest applies.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { SITE_URL } from '../src/site-config.ts';

const OUT = join(import.meta.dirname, '..', 'out');
const DEMO = 'demo';
const NOINDEX = '<meta name="robots" content="noindex, nofollow"/>';
const APP_ONLY = /^\/(?:app|api|login|sign-up)(?:[/?#]|$)/;
const ATTR = /\s(href|src|content)="([^"]*)"/g;

const inDemo = (page: string) => page.split(sep)[0] === DEMO;

function* htmlFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* htmlFiles(path);
    else if (name.endsWith('.html')) yield path;
  }
}

/** The file a static host answers a site path with, as Cloudflare's assets serve folders. */
function served(path: string): boolean {
  const file = join(OUT, decodeURIComponent(path));
  if (path.endsWith('/')) return existsSync(join(file, 'index.html'));
  return existsSync(file) && statSync(file).isFile();
}

if (!existsSync(OUT)) {
  console.error('out/ is missing: run `pnpm build` first');
  process.exit(1);
}

const problems: string[] = [];
let checked = 0;

/** A page's path and its address in each language: Vietnamese at the root, English under /en. */
function addresses(page: string) {
  const path = `/${page.replace(/index\.html$/, '')}`;
  const vi = path.replace(/^\/en\//, '/');
  return { path, locale: path.startsWith('/en/') ? 'en' : 'vi', expected: { vi, en: `/en${vi}`, 'x-default': vi } };
}

const titles = new Map<string, string>();
function checkLanguages(page: string, html: string) {
  const { locale, expected } = addresses(page);
  for (const [lang, path] of Object.entries(expected)) {
    if (!html.includes(`<link rel="alternate" hrefLang="${lang}" href="${SITE_URL}${path}"/>`)) problems.push(`${page}: no ${lang} alternate ${path}`);
  }
  if (!html.includes(`<meta property="og:image" content="${SITE_URL}/og/${locale}.png"/>`)) problems.push(`${page}: does not share og/${locale}.png`);
  const title = `${locale} ${/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? ''}`;
  const other = titles.get(title);
  if (other) problems.push(`${page}: same title as ${other}`);
  titles.set(title, page);
}
const JSON_LD = /<script type="application\/ld\+json">([^<]*)<\/script>/g;
for (const file of htmlFiles(OUT)) {
  const page = relative(OUT, file);
  const html = readFileSync(file, 'utf8');
  for (const [, json = ''] of html.matchAll(JSON_LD)) {
    try {
      if (!Array.isArray(JSON.parse(json)['@graph'])) problems.push(`${page}: structured data has no @graph`);
    } catch {
      problems.push(`${page}: structured data is not JSON`);
    }
  }
  if (inDemo(page)) {
    if (!html.includes(NOINDEX)) problems.push(`${page}: may be indexed`);
  } else if (!/^(?:404|_not-found)[/.]/.test(page)) {
    if (!JSON_LD.test(html)) problems.push(`${page}: has no structured data`);
    checkLanguages(page, html);
  }
  JSON_LD.lastIndex = 0;
  for (const [, attr, raw = ''] of html.matchAll(ATTR)) {
    let value = raw.replaceAll('&amp;', '&');
    if (value.startsWith(`${SITE_URL}/`)) value = value.slice(SITE_URL.length);
    else if (attr === 'content') continue;
    if (!value.startsWith('/') || value.startsWith('//')) {
      if (/^(?:https:|mailto:|#|data:)/.test(value) || value === '') continue;
      problems.push(`${page}: ${value} is neither a site path nor https`);
      continue;
    }
    const path = value.split(/[?#]/)[0] ?? value;
    checked++;
    if (APP_ONLY.test(path)) problems.push(`${page}: ${value} leads to the web app`);
    else if (!served(path)) problems.push(`${page}: ${value} is not in out/`);
  }
}

// The sitemap: every page once, with its address in each language.
const sitemap = readFileSync(join(OUT, 'sitemap.xml'), 'utf8');
const entries = [...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(([, entry = '']) => entry);
if (entries.length !== titles.size) problems.push(`sitemap.xml: ${entries.length} pages, out/ has ${titles.size}`);
for (const entry of entries) {
  const loc = /<loc>([^<]*)<\/loc>/.exec(entry)?.[1] ?? '';
  const { expected } = addresses(`${loc.slice(SITE_URL.length + 1)}index.html`);
  for (const [lang, path] of Object.entries(expected)) {
    if (!entry.includes(`hreflang="${lang}" href="${SITE_URL}${path}"`)) problems.push(`sitemap.xml: ${loc} has no ${lang} alternate ${path}`);
  }
}

// llms.txt: the English front and download pages, then one link per English guide, all served.
const llms = readFileSync(join(OUT, 'llms.txt'), 'utf8');
const llmsLinks = [...llms.matchAll(/^- \[[^\]]+\]\(([^)]+)\)/gm)].map(([, url = '']) => url);
const englishGuides = [...htmlFiles(join(OUT, 'en', 'docs'))].length;
if (llmsLinks.length !== englishGuides + 2) problems.push(`llms.txt: ${llmsLinks.length} links for ${englishGuides} English guides and 2 pages`);
for (const url of llmsLinks) {
  if (!url.startsWith(`${SITE_URL}/`)) problems.push(`llms.txt: ${url} is not on ${SITE_URL}`);
  else if (!served(url.slice(SITE_URL.length))) problems.push(`llms.txt: ${url} is not in out/`);
}

// The share images: a PNG's size sits in its IHDR chunk, right after the signature.
for (const locale of ['vi', 'en']) {
  const png = readFileSync(join(OUT, 'og', `${locale}.png`));
  const size = `${png.readUInt32BE(16)}×${png.readUInt32BE(20)}`;
  if (png.toString('latin1', 1, 4) !== 'PNG' || size !== '1200×630') problems.push(`og/${locale}.png: not a 1200×630 PNG (${size})`);
}

if (problems.length) {
  console.error([...new Set(problems)].join('\n'));
  if (!existsSync(join(OUT, DEMO))) console.error('out/demo is missing: run `pnpm --filter demo build` and `pnpm --filter site add-demo`');
  process.exit(1);
}
console.log(`out/: ${checked} site links, all served`);
