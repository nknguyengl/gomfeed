// Checks the exported site in out/: every link and asset a page names inside the site must be a
// file the static host serves, and none may lead to the web app (/app, /api, /login, /sign-up),
// which gomfeed.com does not have. The site's own absolute URLs (canonical, alternates, share
// picture) are checked as paths. Run after `next build`.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { SITE_URL } from '../src/site-config.ts';

const OUT = join(import.meta.dirname, '..', 'out');
const APP_ONLY = /^\/(?:app|api|login|sign-up)(?:[/?#]|$)/;
const ATTR = /\s(href|src|content)="([^"]*)"/g;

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
for (const file of htmlFiles(OUT)) {
  const page = relative(OUT, file);
  for (const [, attr, raw = ''] of readFileSync(file, 'utf8').matchAll(ATTR)) {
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

if (problems.length) {
  console.error([...new Set(problems)].join('\n'));
  process.exit(1);
}
console.log(`out/: ${checked} site links, all served`);
