// agent.lock: exclusive create with our PID, so two `gomfeed run` never poll with the same journal.
// A lock left by a dead process is taken over.
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { AgentError } from './agent-error.ts';

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'; // exists, owned by someone else
  }
}

const readPid = (path: string): number | null => {
  try {
    const pid = Number(readFileSync(path, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
};

/** PID of a live agent holding the lock, if any. */
export function lockHolder(path: string, alive: (pid: number) => boolean = isProcessAlive): number | null {
  const pid = readPid(path);
  return pid !== null && pid !== process.pid && alive(pid) ? pid : null;
}

/** Returns a release function. Throws when a live process holds the lock. */
export function acquireLock(path: string, alive: (pid: number) => boolean = isProcessAlive): () => void {
  mkdirSync(dirname(path), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return () => {
        try {
          if (readPid(path) === process.pid) unlinkSync(path);
        } catch {
          // already gone
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const holder = lockHolder(path, alive);
      if (holder !== null) {
        throw new AgentError('BAD_INPUT', `the agent is already running (pid ${holder})`, `stop it first (gomfeed daemon stop), or remove ${path} if that pid is not the agent`);
      }
      try {
        unlinkSync(path);
      } catch {
        // raced with another starter
      }
    }
  }
  throw new AgentError('BAD_INPUT', `could not acquire ${path}`);
}
