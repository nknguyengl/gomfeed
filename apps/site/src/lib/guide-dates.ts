import { execFileSync } from 'node:child_process';
import path from 'node:path';

/** The guides' folder, as docs-source reads it; the build runs from apps/site. */
const GUIDES_DIR = path.resolve(process.cwd(), '../web/content/docs');

let dates: Map<string, string> | undefined;

/**
 * The date of the last commit that changed each guide file, keyed by its path inside the guides
 * folder (`desktop/backups.en.mdx`). Empty when git cannot tell: no repository, or a shallow clone
 * whose one commit would date every file alike. One `git log` answers for every file.
 */
function lastCommitDates(): Map<string, string> {
  if (dates) return dates;
  dates = new Map();
  try {
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: GUIDES_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    if (git('rev-parse', '--is-shallow-repository').trim() !== 'false') return dates;
    let date = '';
    for (const line of git('log', '--format=%x00%cI', '--name-only', '--relative', '--', '.').split('\n')) {
      if (line.startsWith('\0')) date = line.slice(1);
      else if (line && !dates.has(line)) dates.set(line, date);
    }
  } catch {
    // No git here: pages carry no modified date rather than a made-up one.
  }
  return dates;
}

/** When a guide file last changed in git, as an ISO date; undefined when git does not know. */
export const guideModified = (file: string): string | undefined => lastCommitDates().get(file);
