// Copies the per-user install scripts into public/, so this origin serves them at /install.sh and
// /install.ps1. packaging/install is their only source; the copies are not committed.
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';

const from = join(import.meta.dirname, '..', '..', '..', 'packaging', 'install');
const to = join(import.meta.dirname, '..', 'public');
for (const name of ['install.sh', 'install.ps1']) copyFileSync(join(from, name), join(to, name));
