// The agent's install scripts, served by gomfeed.com at /install.sh and /install.ps1 like the web
// app serves them. packaging/install keeps the one copy; the site's public/ gets it at build time, with
// the install statistics key when GOMFEED_POSTHOG_KEY is set (the release build only).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withStatsKey } from '../src/install-scripts.ts';

const from = join(import.meta.dirname, '..', '..', '..', 'packaging', 'install');
const to = join(import.meta.dirname, '..', 'public');
const key = process.env.GOMFEED_POSTHOG_KEY?.trim();
for (const name of ['install.sh', 'install.ps1']) {
  writeFileSync(join(to, name), withStatsKey(readFileSync(join(from, name), 'utf8'), key));
}
