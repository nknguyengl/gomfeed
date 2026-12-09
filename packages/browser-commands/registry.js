// Command registry: each command file calls `cli({...})` once at import; `index.js` imports them all and
// exports the list the agent's command host runs.

/** How a command reaches its data. Only COOKIE matters to the host: it opens `https://<domain>` first. */
export const Strategy = Object.freeze({ PUBLIC: 'public', COOKIE: 'cookie', INTERCEPT: 'intercept', UI: 'ui' });

const registry = new Map();

/**
 * Registers a command. `access` must say whether it reads or writes, so a write can never pass as a read.
 * `navigateBefore` is resolved here: an explicit value wins, else a COOKIE command with a domain starts on
 * the domain's home page, else the command navigates itself.
 */
export function cli(cmd) {
  const key = `${cmd.site}/${cmd.name}`;
  if (cmd.access !== 'read' && cmd.access !== 'write') throw new Error(`Command ${key} must declare access: 'read' | 'write'`);
  if (typeof cmd.func !== 'function') throw new Error(`Command ${key} has no func`);
  if (registry.has(key)) throw new Error(`Command ${key} is registered twice`);
  const strategy = cmd.strategy ?? Strategy.COOKIE;
  let navigateBefore = cmd.navigateBefore;
  if (navigateBefore === undefined) navigateBefore = strategy === Strategy.COOKIE && cmd.domain ? `https://${cmd.domain}` : false;
  const normalized = Object.freeze({ ...cmd, strategy, navigateBefore, args: cmd.args ?? [] });
  registry.set(key, normalized);
  return normalized;
}

/** Every command registered so far, in registration order. */
export const registeredCommands = () => [...registry.values()];
