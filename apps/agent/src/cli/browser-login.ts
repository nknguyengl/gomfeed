// `gomfeed login` through the browser: a loopback server on 127.0.0.1 receives a one-time code from
// the web app's approval page; the code works only with this run's PKCE verifier.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { hostname as osHostname } from 'node:os';
import { CliLoginCode } from '@gomfeed/contracts/agent';
import { AgentError } from '../agent-error.ts';

export const BROWSER_LOGIN_TIMEOUT_MS = 5 * 60_000;

export interface BrowserLoginDeps {
  /** Opens the approval page; the default asks the OS. Failing to open is not an error: the URL is printed too. */
  openUrl?: (url: string) => void;
  print?: (line: string) => void;
  timeoutMs?: number;
  hostname?: string;
  platform?: NodeJS.Platform;
}

export interface BrowserLoginResult {
  code: string;
  verifier: string;
}

const base64url = (bytes: Buffer) => bytes.toString('base64url');

/** The S256 challenge of a PKCE verifier (RFC 7636). */
export const pkceChallenge = (verifier: string) => base64url(createHash('sha256').update(verifier).digest());

/** Opens `url` in the default browser without a shell: `open` on macOS, the URL handler on Windows. */
export function openInBrowser(url: string, platform: NodeJS.Platform = process.platform): void {
  const [command, args] = platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['open', [url]];
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // The URL is printed; the member can open it by hand.
  }
}

const PAGE = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>` +
  `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.25rem">${title}</h1><p>${body}</p></body></html>`;

function answer(res: ServerResponse, status: number, title: string, body: string): void {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', connection: 'close' });
  res.end(PAGE(title, body));
}

/**
 * Opens the approval page of the Gomfeed at `webUrl` and waits, up to five minutes, for the browser
 * to come back to the loopback with this run's `state`. A callback with another state is refused
 * and the wait goes on; the member saying no, or the time running out, ends it with an error.
 */
export async function browserLogin(webUrl: string, deps: BrowserLoginDeps = {}): Promise<BrowserLoginResult> {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'darwin' && platform !== 'win32') {
    throw new AgentError('NEED_SETUP', 'browser login works on macOS and Windows', 'run `gomfeed login --token` with a token from the Agents page');
  }
  const print = deps.print ?? ((line: string) => console.log(line));
  const verifier = base64url(randomBytes(32));
  const state = base64url(randomBytes(32));
  const host = (deps.hostname ?? osHostname()).trim().slice(0, 100) || 'unknown';

  let settle!: { resolve: (code: string) => void; reject: (err: Error) => void };
  const outcome = new Promise<string>((resolve, reject) => {
    settle = { resolve, reject };
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'GET' || url.pathname !== '/callback') {
      answer(res, 404, 'Not found', 'This address only takes the sign-in from Gomfeed.');
      return;
    }
    if (url.searchParams.get('state') !== state) {
      answer(res, 400, 'Sign-in not accepted', 'This page does not belong to the sign-in that is waiting. Start the sign-in again from Gomfeed.');
      return;
    }
    if (url.searchParams.get('error') === 'denied') {
      answer(res, 200, 'Sign-in cancelled', 'Nothing was changed. You can close this tab.');
      settle.reject(new AgentError('NEED_LOGIN', 'the sign-in was cancelled in the browser'));
      return;
    }
    const code = CliLoginCode.safeParse(url.searchParams.get('code'));
    if (!code.success) {
      answer(res, 400, 'Sign-in not accepted', 'The browser sent no usable code. Start the sign-in again from Gomfeed.');
      settle.reject(new AgentError('UPSTREAM_BROKEN', 'the browser came back without a usable code'));
      return;
    }
    answer(res, 200, 'Signed in', 'Gomfeed is finishing the sign-in. You can close this tab.');
    settle.resolve(code.data);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const page = new URL('/cli/authorize', webUrl);
  page.search = new URLSearchParams({ port: String(port), state, challenge: pkceChallenge(verifier), host, os: platform }).toString();

  const timer = setTimeout(
    () => settle.reject(new AgentError('NEED_LOGIN', 'no answer from the browser within 5 minutes', 'run `gomfeed login` again')),
    deps.timeoutMs ?? BROWSER_LOGIN_TIMEOUT_MS,
  );
  try {
    print(`opening ${page.origin} to approve this computer; if no browser opens, visit:`);
    print(page.toString());
    (deps.openUrl ?? ((url: string) => openInBrowser(url, platform)))(page.toString());
    return { code: await outcome, verifier };
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}
