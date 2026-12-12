// Helpers every `gomfeed` command shares: argument parsing, usage, output and the hidden token prompt.
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import { AgentError, errorMessage } from '../agent-error.ts';

export const USAGE = `usage: gomfeed <command>

  setup [--url <url>] [--web-url <url>] [--profile <name>]... [--token] [--force]
                               log in, open the profile's Chrome to log in to the networks, check, start the daemon
  login [--url <url>] [--web-url <url>] [--profile <name>]... [--token] [--force] [--revoke-previous] [--json]
                               log in through the browser; --token asks for an enr_ token from the web instead;
                               --web-url opens the approval page at another address than --url;
                               --force logs in again, keeping the profiles unless --profile is given;
                               --revoke-previous then revokes the agent this machine had before,
                               staying on its Gomfeed address when --url is not given
  auth status [--json]         show this machine's login (with --json, the workspace's name from the server)
  auth logout [--revoke]       remove this machine's login; --revoke first revokes the agent on the server
  daemon start [--foreground]|stop|restart|status|remove
  daemon logs [-f] [--lines <n>]
  daemon autostart enable|disable|status
  profile open <name>          open the profile's Chrome window to log in to the networks
  profile add|remove <name> [--json]
                               give the agent another Chrome profile, or take one away (its Chrome folder is kept)
  profile status [<name>] [--json]
                               which networks the profiles' open Chrome windows are logged in to
  writes on|off|status         turn posting of hub-approved comments on this machine on or off (off by default)
  doctor [--json]              check the hub, the login, Chrome and the profiles' logins
  status [--json]              show this agent's login and state
  update                       install the newest signed release now
  version | --version`;

export const JSON_OPTION = { json: { type: 'boolean' } } as const;

export const printJson = (value: unknown) => console.log(JSON.stringify(value));

export const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);

export function args<T extends ParseArgsOptionsConfig>(argv: string[], options: T) {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch (err) {
    throw new AgentError('BAD_INPUT', errorMessage(err), USAGE);
  }
}

export const printError = (err: AgentError) => console.error(`${err.code}: ${err.message}${err.hint ? `\nhint: ${err.hint}` : ''}`);

export const quoteName = (name: string) => (/\s/.test(name) ? `"${name}"` : name);

type Input = NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?: (on: boolean) => unknown };

/**
 * Reads a secret without echoing it: typed at a prompt on a terminal, else the first line of stdin
 * (`gomfeed login --token < file`). Never on the command line, so it stays out of shell history.
 */
export async function readSecret(prompt: string, input: Input = process.stdin, output: NodeJS.WritableStream = process.stderr): Promise<string> {
  if (!input.isTTY || !input.setRawMode) {
    let text = '';
    for await (const chunk of input) {
      text += String(chunk);
      if (text.includes('\n')) break;
    }
    return text.split(/\r?\n/)[0]!.trim();
  }
  output.write(prompt);
  input.setRawMode(true);
  input.resume();
  try {
    return await new Promise<string>((resolve, reject) => {
      let value = '';
      const onData = (chunk: Buffer | string) => {
        for (const ch of String(chunk)) {
          if (ch === '\r' || ch === '\n') {
            input.removeListener('data', onData);
            resolve(value.trim());
            return;
          }
          if (ch === '\u0003') {
            input.removeListener('data', onData);
            reject(new AgentError('INTERRUPTED', 'cancelled'));
            return;
          }
          if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
          else if (ch >= ' ') value += ch;
        }
      };
      input.on('data', onData);
    });
  } finally {
    input.setRawMode(false);
    input.pause();
    output.write('\n');
  }
}

/** Waits for Enter on a terminal; returns false at once when stdin is not one. */
export async function waitForEnter(prompt: string, input: Input = process.stdin): Promise<boolean> {
  if (!input.isTTY) return false;
  process.stdout.write(prompt);
  input.resume();
  await new Promise<void>((resolve) => {
    const onData = (chunk: Buffer | string) => {
      if (String(chunk).includes('\n') || String(chunk).includes('\r')) {
        input.removeListener('data', onData);
        resolve();
      }
    };
    input.on('data', onData);
  });
  input.pause();
  return true;
}
