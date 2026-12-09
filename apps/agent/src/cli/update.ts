// `gomfeed update`: install the newest signed release now instead of waiting for the hub to ask for it.
import { AgentError } from '../agent-error.ts';
import type { AgentPaths } from '../paths.ts';
import { createSelfUpdater } from '../self-update.ts';
import { AGENT_VERSION } from '../version.ts';
import { daemonAction, daemonRunning } from './daemon.ts';
import { args, log, USAGE } from './shared.ts';

export async function cmdUpdate(argv: string[], paths: AgentPaths): Promise<void> {
  const { positionals } = args(argv, {});
  if (positionals.length) throw new AgentError('BAD_INPUT', '`update` takes no arguments', USAGE);
  if (!paths.packaged) throw new AgentError('BAD_INPUT', 'this agent runs from source', 'update it with git pull and pnpm install');
  const updater = createSelfUpdater({ paths, version: AGENT_VERSION, log });
  const result = await updater.checkLatest(AbortSignal.timeout(15 * 60_000));
  if (result.outcome === 'none') {
    console.log(result.detail || `${AGENT_VERSION} is the newest release`);
    return;
  }
  console.log(`downloaded and verified ${result.version}`);
  // The launcher applies a staged version when it starts, after the same checks as any update.
  if (daemonRunning(paths)) await daemonAction('restart', paths);
  else console.log('it runs from the next `gomfeed daemon start`');
}
