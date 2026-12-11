// The agent's install scripts, served by gomfeed.com at /install.sh and /install.ps1 like the web
// app serves them. packaging/install keeps the one copy; the site's public/ gets it at build time.
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';

const from = join(import.meta.dirname, '..', '..', '..', 'packaging', 'install');
const to = join(import.meta.dirname, '..', 'public');
for (const name of ['install.sh', 'install.ps1']) copyFileSync(join(from, name), join(to, name));
