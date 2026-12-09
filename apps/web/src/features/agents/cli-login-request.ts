import { PkceChallenge } from '@gomfeed/contracts';

const BASE64URL = /^[A-Za-z0-9_-]{16,128}$/;

/** What `gomfeed login` put in the URL it opened. */
export interface CliLoginRequest {
  port: number;
  state: string;
  challenge: string;
  host: string;
  os: 'darwin' | 'win32';
}

const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : undefined);

/**
 * The query `gomfeed login` opens, or null when any part is missing or malformed. The port is the
 * CLI's loopback; the redirect host is always 127.0.0.1, never taken from the query.
 */
export function parseCliLoginRequest(query: Record<string, string | string[] | undefined>): CliLoginRequest | null {
  const port = one(query.port);
  const state = one(query.state);
  const challenge = one(query.challenge);
  const host = one(query.host)?.trim();
  const os = one(query.os);
  if (!port || !/^\d{4,5}$/.test(port) || Number(port) < 1024 || Number(port) > 65535) return null;
  if (!state || !BASE64URL.test(state)) return null;
  if (!challenge || !PkceChallenge.safeParse(challenge).success) return null;
  if (!host || host.length > 100) return null;
  if (os !== 'darwin' && os !== 'win32') return null;
  return { port: Number(port), state, challenge, host, os };
}

/** Where the browser goes back to the CLI: its loopback, with the code or the refusal. */
export function cliCallbackUrl(request: Pick<CliLoginRequest, 'port' | 'state'>, outcome: { code: string } | { error: 'denied' }): string {
  const url = new URL(`http://127.0.0.1:${request.port}/callback`);
  if ('code' in outcome) url.searchParams.set('code', outcome.code);
  else url.searchParams.set('error', outcome.error);
  url.searchParams.set('state', request.state);
  return url.toString();
}
