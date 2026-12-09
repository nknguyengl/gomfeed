// Browser processes left behind by a read. Playwright starts Firefox as the leader of its own process
// group, so killing the read's group does not reach it; the container belongs to the reader, so any
// Camoufox or Firefox process found while no read runs is a leftover.
import fs from 'node:fs';
import path from 'node:path';

export interface Browsers {
  /** Pids of the browser processes running now. */
  list(): number[];
  /** SIGKILLs every browser process; a process already gone is skipped. */
  sweep(): void;
}

const BROWSER = /camoufox|firefox/i;

/**
 * Browsers found under `procDir` (Linux `/proc`). Only the program name (argv[0]) is matched, never
 * the arguments, so a keyword cannot make a read's own process look like a browser. Where there is
 * no `procDir` (a dev machine), there is nothing to list.
 */
export function procBrowsers(procDir = '/proc', kill: (pid: number) => void = (pid) => process.kill(pid, 'SIGKILL')): Browsers {
  const list = (): number[] => {
    let entries: string[];
    try {
      entries = fs.readdirSync(procDir);
    } catch {
      return [];
    }
    const pids: number[] = [];
    for (const entry of entries) {
      const pid = Number(entry);
      if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) continue;
      try {
        const program = fs.readFileSync(path.join(procDir, entry, 'cmdline'), 'utf8').split('\0')[0] ?? '';
        if (BROWSER.test(path.basename(program))) pids.push(pid);
      } catch {
        // the process ended while listing
      }
    }
    return pids;
  };
  return {
    list,
    sweep() {
      for (const pid of list()) {
        try {
          kill(pid);
        } catch {
          // already gone
        }
      }
    },
  };
}
