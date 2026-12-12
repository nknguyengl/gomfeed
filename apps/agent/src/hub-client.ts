// fetch-based client for `/agent/v1`. Every response is parsed with the contract schemas; the device
// secret only ever goes into the Authorization header of requests to the hub's own origin.
import { z } from 'zod';
import {
  AGENT_PROTOCOL_PATH,
  AgentIdentityResponse,
  CliExchangeResponse,
  EnrollResponse,
  ErrorBody,
  LeaseResponse,
  POLL_MAX_WAIT_MS,
  PollResponse,
  PresignResponse,
  RotateResponse,
  SetProfilesResponse,
  WhoamiResponse,
  type AgentHello,
  type CliExchangeRequest,
  type EnrollRequest,
  type ErrorCode,
  type JobResult,
  type PresignRequest,
} from '@gomfeed/contracts/agent';

/**
 * `status` 0 means the hub could not be reached (DNS, refused, reset, timeout). `protocol` means the
 * hub answered 2xx with a body that does not match the contract.
 */
export class HubError extends Error {
  readonly status: number;
  readonly code: ErrorCode | null;
  readonly protocol: boolean;
  /** The `error.message` of the hub's ErrorBody, when the answer carried one. */
  readonly detail: string | null;
  constructor(status: number, message: string, opts: { code?: ErrorCode | null; protocol?: boolean; detail?: string | null } = {}) {
    super(message);
    this.name = 'HubError';
    this.status = status;
    this.code = opts.code ?? null;
    this.protocol = opts.protocol ?? false;
    this.detail = opts.detail ?? null;
  }
}

/** The agent was revoked, its owner left the workspace, or the secret is wrong. */
export const isUnauthorized = (err: unknown): boolean => err instanceof HubError && err.status === 401;
/** Fencing: the lease is no longer ours (expired, re-leased, or the job was cancelled). */
export const isLeaseConflict = (err: unknown): boolean => err instanceof HubError && err.status === 409;
/** The job is gone on the hub; nothing will ever accept a result for it. */
export const isNotFound = (err: unknown): boolean => err instanceof HubError && err.status === 404;
/** Worth retrying later with backoff: unreachable, draining (503), or a 5xx. */
export const isTransient = (err: unknown): boolean => err instanceof HubError && !err.protocol && (err.status === 0 || err.status === 429 || err.status >= 500);

/** `job` stays unparsed here: the allowlist parses it strictly so a refusal can still be reported. */
export const RawPollResponse = PollResponse.extend({ job: z.unknown() });
export type RawPollResponse = z.infer<typeof RawPollResponse>;

export interface Credentials {
  agentId: string;
  deviceSecret: string;
}

export interface HubClient {
  readonly hubUrl: string;
  enroll(req: EnrollRequest): Promise<EnrollResponse>;
  /** Trades the code the browser handed to `gomfeed login`, with its PKCE verifier, for an enrollment token. */
  cliExchange(req: CliExchangeRequest): Promise<CliExchangeResponse>;
  /** Checks the credentials without side effects: no lease, no presence update. */
  whoami(signal?: AbortSignal): Promise<WhoamiResponse>;
  /** The workspace and owner by name. 404 on a hub older than the desktop app's account page. */
  identity(signal?: AbortSignal): Promise<AgentIdentityResponse>;
  /** Replaces the agent's Chrome profiles on the hub; returns the new list by name. 404 on an older hub. */
  setProfiles(profiles: string[], signal?: AbortSignal): Promise<SetProfilesResponse>;
  /** The agent revokes itself; 401 when it already was. 404 on an older hub. */
  leave(signal?: AbortSignal): Promise<void>;
  poll(hello: AgentHello, signal?: AbortSignal): Promise<RawPollResponse>;
  start(jobId: string, leaseToken: string, signal?: AbortSignal): Promise<LeaseResponse>;
  heartbeat(jobId: string, leaseToken: string, signal?: AbortSignal): Promise<LeaseResponse>;
  /** Resolves when the hub acknowledged the result (any 2xx). */
  result(jobId: string, result: JobResult, signal?: AbortSignal): Promise<void>;
  rotate(signal?: AbortSignal): Promise<RotateResponse>;
  presign(req: PresignRequest, signal?: AbortSignal): Promise<PresignResponse>;
  upload(presigned: PresignResponse, body: Uint8Array<ArrayBuffer>, signal?: AbortSignal): Promise<void>;
}

export interface HubClientOptions {
  hubUrl: string;
  /** Read on every request, so a rotated secret takes effect immediately. */
  credentials?: () => Credentials;
  fetch?: typeof fetch;
  /** Per-request timeout for everything but `poll`, which waits up to its `waitMs` plus this. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

export function createHubClient(opts: HubClientOptions): HubClient {
  const doFetch = opts.fetch ?? fetch;
  const origin = new URL(opts.hubUrl).origin;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const bearer = (): string => {
    if (!opts.credentials) throw new Error('this hub client has no credentials');
    const c = opts.credentials();
    return `Bearer ${c.agentId}:${c.deviceSecret}`;
  };

  async function send(
    path: string,
    init: { method: string; body?: unknown; auth: boolean; signal?: AbortSignal; timeoutMs?: number; ignoreBody?: boolean },
  ): Promise<unknown> {
    const signals = [AbortSignal.timeout(init.timeoutMs ?? timeoutMs)];
    if (init.signal) signals.push(init.signal);
    const headers: Record<string, string> = { accept: 'application/json' };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    if (init.auth) headers.authorization = bearer();
    let res: Response;
    try {
      res = await doFetch(`${origin}${AGENT_PROTOCOL_PATH}${path}`, {
        method: init.method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.any(signals),
        redirect: 'error', // never replay the bearer to another location
      });
    } catch (err) {
      if (init.signal?.aborted) throw init.signal.reason ?? err;
      throw new HubError(0, `hub unreachable: ${(err as Error).message}`);
    }
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      let code: ErrorCode | null = null;
      let detail: string | null = null;
      let message = `hub answered ${res.status}`;
      try {
        const body = ErrorBody.safeParse(JSON.parse(text));
        if (body.success) {
          code = body.data.error.code;
          detail = body.data.error.message;
          message = `hub answered ${res.status} ${code}: ${body.data.error.message}`;
        }
      } catch {
        // Not JSON (a proxy page, say): keep the status line only.
      }
      throw new HubError(res.status, message, { code, detail });
    }
    if (!text || init.ignoreBody) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new HubError(res.status, `hub answered ${res.status} with a body that is not JSON`, { protocol: true });
    }
  }

  function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
    const r = schema.safeParse(value);
    if (!r.success) throw new HubError(200, `unexpected ${what} response: ${z.prettifyError(r.error).slice(0, 500)}`, { protocol: true });
    return r.data;
  }

  return {
    hubUrl: origin,
    async enroll(req) {
      return parse(EnrollResponse, await send('/enroll', { method: 'POST', body: req, auth: false }), 'enroll');
    },
    async cliExchange(req) {
      return parse(CliExchangeResponse, await send('/cli-exchange', { method: 'POST', body: req, auth: false }), 'cli-exchange');
    },
    async whoami(signal) {
      return parse(WhoamiResponse, await send('/whoami', { method: 'GET', auth: true, signal }), 'whoami');
    },
    async identity(signal) {
      return parse(AgentIdentityResponse, await send('/identity', { method: 'GET', auth: true, signal }), 'identity');
    },
    async setProfiles(profiles, signal) {
      return parse(SetProfilesResponse, await send('/profiles', { method: 'PUT', body: { profiles }, auth: true, signal }), 'profiles');
    },
    async leave(signal) {
      await send('/leave', { method: 'POST', body: {}, auth: true, signal, ignoreBody: true });
    },
    async poll(hello, signal) {
      const wait = Math.min(hello.waitMs, POLL_MAX_WAIT_MS);
      const body = await send('/poll', { method: 'POST', body: hello, auth: true, signal, timeoutMs: wait + timeoutMs });
      return parse(RawPollResponse, body, 'poll');
    },
    async start(jobId, leaseToken, signal) {
      return parse(LeaseResponse, await send(`/jobs/${encodeURIComponent(jobId)}/start`, { method: 'POST', body: { leaseToken }, auth: true, signal }), 'start');
    },
    async heartbeat(jobId, leaseToken, signal) {
      return parse(LeaseResponse, await send(`/jobs/${encodeURIComponent(jobId)}/heartbeat`, { method: 'POST', body: { leaseToken }, auth: true, signal }), 'heartbeat');
    },
    async result(jobId, result, signal) {
      await send(`/jobs/${encodeURIComponent(jobId)}/result`, { method: 'POST', body: result, auth: true, signal, ignoreBody: true });
    },
    async rotate(signal) {
      return parse(RotateResponse, await send('/rotate', { method: 'POST', body: {}, auth: true, signal }), 'rotate');
    },
    async presign(req, signal) {
      return parse(PresignResponse, await send('/artifacts/presign', { method: 'POST', body: req, auth: true, signal }), 'presign');
    },
    async upload(presigned, body, signal) {
      const url = new URL(presigned.url, origin);
      if (url.protocol !== 'https:' && url.origin !== origin) throw new HubError(0, 'refusing a non-https upload URL', { protocol: true });
      const headers: Record<string, string> = { ...presigned.headers };
      // Same origin: the hub's disk store authenticates the agent. Elsewhere (S3) the URL is signed itself.
      if (url.origin === origin) headers.authorization = bearer();
      const signals = [AbortSignal.timeout(timeoutMs * 4)];
      if (signal) signals.push(signal);
      let res: Response;
      try {
        res = await doFetch(url, { method: presigned.method, headers, body, signal: AbortSignal.any(signals), redirect: 'error' });
      } catch (err) {
        if (signal?.aborted) throw signal.reason ?? err;
        throw new HubError(0, `artifact upload failed: ${(err as Error).message}`);
      }
      await res.arrayBuffer().catch(() => undefined);
      if (!res.ok) throw new HubError(res.status, `artifact upload answered ${res.status}`);
    },
  };
}
