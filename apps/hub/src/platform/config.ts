import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { AgentVersion, LLM_PROVIDER_KINDS, LLM_TASKS, SupportUrl, type LlmProviderKind, type LlmTask } from '@gomfeed/contracts';
import { z } from 'zod';
import { normalizeAllowedTarget } from './llm/ssrf-guard.ts';

/**
 * Two separate env schemas:
 * - runtime (the long-running hub process) connects as hub_app / hub_system and must never hold
 *   the hub_owner DSN, so it refuses to start when MIGRATION_DATABASE_URL is present;
 * - `hub migrate` (one-shot) gets only the hub_owner DSN and the backup directory.
 * Errors name the offending variables and never echo their values.
 */

const postgresUrl = z
  .string()
  .refine((value) => URL.canParse(value) && /^postgres(ql)?:$/.test(new URL(value).protocol), 'postgres url');

/** 32 random bytes, base64 encoded (`openssl rand -base64 32`). */
const kek = z
  .string()
  .transform((value) => Buffer.from(value, 'base64'))
  .refine((key) => key.length === 32, '32 bytes base64');

const httpUrl = z
  .string()
  .refine((value) => URL.canParse(value) && /^https?:$/.test(new URL(value).protocol), 'http(s) url');

/**
 * A sender: `address` or `Name <address>`. No line breaks or angle brackets in the name, so the
 * value cannot smuggle a header.
 */
const mailFrom = z
  .string()
  .max(200)
  .refine((value) => /^(?:[^<>\r\n"]{1,100} <[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)$/.test(value), 'address or Name <address>');

/** An OAuth client id or secret as a provider's console shows it: printable, no spaces. */
const oauthClientValue = z.string().regex(/^[\x21-\x7e]{1,300}$/);

const httpsUrl = z.string().refine((value) => URL.canParse(value) && new URL(value).protocol === 'https:', 'https url');

/** A Sentry DSN: https, a public key as the user name, no password, a numeric project id as the path. */
const sentryDsn = z.string().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && /^[a-f0-9]{16,64}$/i.test(url.username) && !url.password && /^\/\d+$/.test(url.pathname) && !url.search && !url.hash;
}, 'sentry dsn');

/** Comma-separated origins (`https://hub.example.com`); paths, queries and `*` are refused. */
const originList = z
  .string()
  .transform((value) => value.split(',').map((item) => item.trim()).filter(Boolean))
  .refine(
    (items) => items.length > 0 && items.every((item) => URL.canParse(item) && new URL(item).origin === item),
    'comma-separated origins',
  );

/** Most user ids `HUB_SYSTEM_ADMINS` may name. */
export const SYSTEM_ADMINS_MAX = 20;

/** Comma-separated user ids (uuid), at most `SYSTEM_ADMINS_MAX`. */
const userIdList = z
  .string()
  .transform((value) => value.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean))
  .refine((items) => items.every((item) => z.uuid().safeParse(item).success), 'comma-separated user ids (uuid)')
  .refine((items) => items.length <= SYSTEM_ADMINS_MAX, `at most ${SYSTEM_ADMINS_MAX} user ids`);

/** A Cloudflare Access team domain: a bare host name, no scheme or path (`team.cloudflareaccess.com`). */
const hostName = z
  .string()
  .regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i, 'a host name such as team.cloudflareaccess.com');

/** Comma-separated origins (`http://10.0.0.5:8000`) or `host:port` entries, normalized. */
const allowedTargetList = z
  .string()
  .transform((value) => value.split(',').map((item) => item.trim()).filter(Boolean))
  .refine((items) => items.every((item) => normalizeAllowedTarget(item) !== null), 'comma-separated origins or host:port entries')
  .transform((items) => items.map((item) => normalizeAllowedTarget(item)!));

/**
 * Origins a workspace's LLM base URL may use even on a private network: the operator's list plus
 * the origin of the hub's own endpoint (that origin only, not every port of its host).
 */
function llmAllowedHosts(list: string[] | undefined, hubUrls: (string | undefined)[]): string[] {
  const targets = new Set(list ?? []);
  for (const url of hubUrls) if (url) targets.add(new URL(url).origin);
  return [...targets];
}

/** The hub's own provider: the model every workspace without one of its own runs on. */
export interface HubLlmConfig {
  kind: LlmProviderKind;
  /** null for `anthropic`, which always calls the Anthropic API. */
  baseUrl: string | null;
  /** Secret: never logged or audited. */
  apiKey: string | null;
  /** The model of each task; a task without its own model runs on the classify model. */
  models: Record<LlmTask, string>;
  /** Built from the deprecated `HUB_OLLAMA_URL` + `HUB_CLASSIFY_MODEL`. */
  legacy: boolean;
}

const modelName = z.string().trim().min(1).max(200);

/** `HUB_LLM_*`, and the deprecated `HUB_OLLAMA_URL` + `HUB_CLASSIFY_MODEL` it replaces. */
const hubLlmEnv = {
  HUB_LLM_KIND: z.enum(LLM_PROVIDER_KINDS).optional(),
  HUB_LLM_BASE_URL: httpUrl.optional(),
  HUB_LLM_API_KEY: z.string().min(1).max(500).optional(),
  HUB_LLM_MODEL_CLASSIFY: modelName.optional(),
  HUB_LLM_MODEL_DETECT: modelName.optional(),
  HUB_LLM_MODEL_SCORE: modelName.optional(),
  HUB_LLM_MODEL_DRAFT: modelName.optional(),
  HUB_LLM_MODEL_SUGGEST_INDUSTRY: modelName.optional(),
  /** Deprecated: `HUB_LLM_KIND=ollama` with `HUB_LLM_BASE_URL`. */
  HUB_OLLAMA_URL: httpUrl.optional(),
  /** Deprecated: `HUB_LLM_MODEL_CLASSIFY`. */
  HUB_CLASSIFY_MODEL: modelName.default('qwen2.5:7b'),
};

type HubLlmEnv = z.infer<z.ZodObject<typeof hubLlmEnv>>;

const modelVariable = (task: LlmTask) => `HUB_LLM_MODEL_${task.toUpperCase()}` as keyof HubLlmEnv;

function checkHubLlm(env: HubLlmEnv, ctx: z.RefinementCtx): void {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  const set = (Object.keys(hubLlmEnv) as (keyof HubLlmEnv)[]).filter(
    (name) => name.startsWith('HUB_LLM_') && name !== 'HUB_LLM_KIND' && env[name] !== undefined,
  );
  if (!env.HUB_LLM_KIND) {
    for (const name of set) issue(name, 'needs HUB_LLM_KIND');
    return;
  }
  if (env.HUB_OLLAMA_URL) issue('HUB_OLLAMA_URL', 'set either HUB_LLM_KIND or the deprecated HUB_OLLAMA_URL, not both');
  if (!env.HUB_LLM_MODEL_CLASSIFY) issue('HUB_LLM_MODEL_CLASSIFY', `required with HUB_LLM_KIND`);
  if (env.HUB_LLM_KIND === 'anthropic') {
    if (!env.HUB_LLM_API_KEY) issue('HUB_LLM_API_KEY', 'required with HUB_LLM_KIND=anthropic');
    if (env.HUB_LLM_BASE_URL) issue('HUB_LLM_BASE_URL', 'not used with HUB_LLM_KIND=anthropic');
  } else if (!env.HUB_LLM_BASE_URL) {
    issue('HUB_LLM_BASE_URL', `required with HUB_LLM_KIND=${env.HUB_LLM_KIND}`);
  }
}

/** Call after `checkHubLlm` passed. */
function hubLlm(env: HubLlmEnv): HubLlmConfig | null {
  if (env.HUB_LLM_KIND) {
    const classify = env.HUB_LLM_MODEL_CLASSIFY!;
    const models = Object.fromEntries(LLM_TASKS.map((task) => [task, (env[modelVariable(task)] as string | undefined) ?? classify]));
    return {
      kind: env.HUB_LLM_KIND,
      baseUrl: env.HUB_LLM_BASE_URL ?? null,
      apiKey: env.HUB_LLM_API_KEY ?? null,
      models: models as Record<LlmTask, string>,
      legacy: false,
    };
  }
  if (!env.HUB_OLLAMA_URL) return null;
  const models = Object.fromEntries(LLM_TASKS.map((task) => [task, env.HUB_CLASSIFY_MODEL]));
  return { kind: 'ollama', baseUrl: env.HUB_OLLAMA_URL, apiKey: null, models: models as Record<LlmTask, string>, legacy: true };
}

/** Strips the raw `HUB_LLM_*` variables and adds the checked `HUB_LLM` and the allowlist. */
function withHubLlm<T extends HubLlmEnv & { HUB_LLM_ALLOWED_HOSTS?: string[] | undefined }>(
  env: T,
): Omit<T, keyof HubLlmEnv | 'HUB_LLM_ALLOWED_HOSTS'> & { HUB_LLM: HubLlmConfig | null; LLM_ALLOWED_HOSTS: string[] } {
  const rest: Record<string, unknown> = { ...env };
  for (const name of [...Object.keys(hubLlmEnv), 'HUB_LLM_ALLOWED_HOSTS']) delete rest[name];
  return {
    ...(rest as Omit<T, keyof HubLlmEnv | 'HUB_LLM_ALLOWED_HOSTS'>),
    HUB_LLM: hubLlm(env),
    LLM_ALLOWED_HOSTS: llmAllowedHosts(env.HUB_LLM_ALLOWED_HOSTS, [env.HUB_LLM_BASE_URL, env.HUB_OLLAMA_URL]),
  };
}

/** Express' named ranges for `trust proxy`. */
const PROXY_RANGE_NAMES = new Set(['loopback', 'linklocal', 'uniquelocal']);

function isProxyAddress(item: string): boolean {
  if (PROXY_RANGE_NAMES.has(item)) return true;
  const [address = '', prefix, ...rest] = item.split('/');
  const family = isIP(address);
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  return /^\d{1,3}$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128);
}

/**
 * Which peers may set `X-Forwarded-For`: a hop count (`1`: the one proxy in front of the hub), or
 * comma-separated addresses, CIDR ranges and the names `loopback`, `linklocal`, `uniquelocal`.
 * `true` (trust every peer) is refused: any client could then pick the address rate limits see.
 */
export type TrustProxy = number | string[];

const trustProxy = z.string().transform((value, ctx): TrustProxy => {
  const trimmed = value.trim();
  if (/^\d{1,2}$/.test(trimmed) && Number(trimmed) >= 1) return Number(trimmed);
  const items = trimmed.split(',').map((item) => item.trim()).filter(Boolean);
  if (items.length === 0 || !items.every(isProxyAddress)) {
    ctx.addIssue({ code: 'custom', message: 'a hop count, or comma-separated addresses, CIDR ranges, loopback, linklocal, uniquelocal' });
    return z.NEVER;
  }
  return items;
});

/** A reply check is due at most this long after its comment was posted (the tracker seeds that far back). */
export const MAX_REPLY_CHECK_OFFSET_SECONDS = 72 * 3600;
const MAX_REPLY_CHECKS = 4;

/**
 * When a posted comment is checked for replies: comma-separated seconds after it was posted,
 * increasing, at most four, none past 72 hours. `off` checks nothing.
 */
const replyCheckOffsets = z
  .string()
  .transform((value, ctx) => {
    if (value.trim().toLowerCase() === 'off') return [];
    const offsets = value.split(',').map((item) => item.trim());
    const valid =
      offsets.length <= MAX_REPLY_CHECKS &&
      offsets.every((item, i) => {
        if (!/^\d{1,7}$/.test(item)) return false;
        const seconds = Number(item);
        return seconds >= 1 && seconds <= MAX_REPLY_CHECK_OFFSET_SECONDS && (i === 0 || seconds > Number(offsets[i - 1]));
      });
    if (!valid) {
      ctx.addIssue({ code: 'custom', message: 'increasing seconds, at most four, none past 72 hours, or off' });
      return z.NEVER;
    }
    return offsets.map(Number);
  });

const runtimeEnvSchema = z
  .object({
    DATABASE_URL: postgresUrl,
    SYSTEM_DATABASE_URL: postgresUrl,
    /** HTTP pool (hub_app). */
    DB_POOL_MAX: z.coerce.number().int().min(1).max(500).default(20),
    /** Separate pool for pg-boss handlers, so background work cannot starve requests. */
    DB_WORKER_POOL_MAX: z.coerce.number().int().min(1).max(500).default(5),
    HUB_KEK: kek,
    BETTER_AUTH_SECRET: z.string().min(32),
    BETTER_AUTH_URL: httpUrl,
    /** Origins allowed to send cookie-carrying writes (CSRF) and trusted by better-auth. */
    HUB_TRUSTED_ORIGINS: originList.optional(),
    /**
     * User ids allowed into the system back office (`/api/system/*`); unset or empty: every such
     * route answers 404 and no system connection is opened.
     */
    HUB_SYSTEM_ADMINS: userIdList.optional(),
    /** Cloudflare Access in front of the back office: team domain and application audience, both or neither. */
    HUB_ACCESS_TEAM_DOMAIN: hostName.optional(),
    HUB_ACCESS_AUD: z.string().min(1).max(200).optional(),
    /** A built single-page app to serve on the hub's origin. Unset: API only (apps/web runs as its own server). */
    HUB_WEB_DIR: z.string().min(1).optional(),
    /** Agents below this version get no jobs until they update. */
    HUB_MIN_AGENT_VERSION: AgentVersion.default('0.1.0'),
    /** Proxies in front of the hub whose `X-Forwarded-For` names the client; unset trusts none. */
    HUB_TRUST_PROXY: trustProxy.optional(),
    /** Per client IP and minute: enrollment attempts, and failed agent authentications. */
    HUB_AGENT_AUTH_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(100_000).default(20),
    /** Industry suggestions one user may ask for in a day before they have a workspace (the first-run wizard). */
    HUB_SUGGEST_PER_USER_PER_DAY: z.coerce.number().int().min(1).max(1000).default(10),
    /** Where job artifacts (screenshots, JSON) go: a local directory, or an S3-compatible bucket. */
    HUB_ARTIFACT_STORE: z.enum(['disk', 's3']).default('disk'),
    /** Required with the disk store. */
    HUB_ARTIFACT_DIR: z.string().min(1).optional(),
    /** Required with the s3 store; `HUB_S3_ENDPOINT` is the service origin, buckets are addressed by path. */
    // https only: agents upload straight to the presigned URL and refuse anything else.
    HUB_S3_ENDPOINT: httpsUrl.optional(),
    HUB_S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/).optional(),
    HUB_S3_REGION: z.string().regex(/^[a-z0-9-]{2,32}$/).optional(),
    HUB_S3_ACCESS_KEY_ID: z.string().min(1).max(128).optional(),
    HUB_S3_SECRET_ACCESS_KEY: z.string().min(1).max(256).optional(),
    /** The hub's own LLM provider (`HUB_LLM_*`); unset, a workspace without its own provider runs no LLM task. */
    ...hubLlmEnv,
    /**
     * `on`: workspaces may add their own LLM providers and route tasks to them (self-hosting).
     * `off` (default): every workspace runs on the hub's provider, and the workspace LLM routes answer 404.
     */
    HUB_WORKSPACE_LLM: z.enum(['on', 'off']).default('off'),
    /**
     * The industry post pool. `on` (default): the hub reads and labels each industry catalog feed
     * once and seeds and feeds workspaces from it. `off`: the pool is neither filled nor used, so no
     * workspace gets catalog posts; workspaces' own sources are read as usual. Not a rollback.
     */
    HUB_POOL: z.enum(['on', 'off']).default('on'),
    /**
     * Facebook group discovery: the hub finds public groups for each live industry, scores them on
     * sampled posts and admits the buyer-rich ones to the industry catalog. `on` (default) needs
     * `HUB_POOL=on` and a hub detect model to do anything; `off` stops every discovery schedule
     * (admitted groups stay in the catalog).
     */
    HUB_GROUP_DISCOVERY: z.enum(['on', 'off']).default('on'),
    /** Origins or `host:port` a workspace's LLM provider may use even when they resolve to a private address. */
    HUB_LLM_ALLOWED_HOSTS: allowedTargetList.optional(),
    /**
     * Telegram Bot API root the workspace bots talk to: Telegram itself, or a self-hosted
     * `telegram-bot-api` server. Tests point it at a fake.
     */
    HUB_TELEGRAM_API_ROOT: httpUrl.default('https://api.telegram.org'),
    /**
     * Discord REST root (`/api`; the version is added per call) the workspace bots talk to. Tests
     * point it at a fake. With the default, only a `wss://*.discord.gg` gateway is accepted.
     */
    HUB_DISCORD_API_ROOT: httpUrl.default('https://discord.com/api'),
    /** Zalo Bot API root the workspace bots talk to (`<root>/bot<token>/<method>`). Tests point it at a fake. */
    HUB_ZALO_API_ROOT: httpUrl.default('https://bot-api.zaloplatforms.com'),
    /**
     * The operator's Telegram bot (secret, never logged) and the chat it writes to: both set, the
     * hub tells the operator when a new industry joins the catalog. Either missing: no message. The
     * token's shape (`<id>:<secret>`) is checked so the logger's pattern for bot URLs covers it.
     */
    HUB_OPS_TELEGRAM_BOT_TOKEN: z.string().regex(/^\d{3,20}:[A-Za-z0-9_-]{20,100}$/).optional(),
    HUB_OPS_TELEGRAM_CHAT_ID: z.string().regex(/^(-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/).optional(),
    /**
     * Firecrawl API key (secret, never logged): with it, an industry suggestion can read the
     * member's website or fanpage. Unset: the link step is hidden and only a description is used.
     */
    HUB_FIRECRAWL_API_KEY: z.string().min(1).max(200).optional(),
    /**
     * Firecrawl API root: the hosted service. A self-hosted Firecrawl fetches whatever names a
     * member types (the hub resolves no DNS), so it must run where it can reach only the public
     * internet, never the hub's network. Tests point it at a fake.
     */
    HUB_FIRECRAWL_URL: httpUrl.default('https://api.firecrawl.dev'),
    /**
     * Serper API key (secret, never logged): with it, group discovery searches Google through
     * Serper first and falls back to Bing's results page. Unset: only the free engines.
     */
    HUB_SERPER_API_KEY: z.string().min(1).max(200).optional(),
    /**
     * YouTube Data API key (secret, never logged): with it, the read worker reads YouTube comments
     * (sent as the `X-Goog-Api-Key` header, never in a URL). Unset: YouTube sources fail with a
     * notice for the operator. The key's shape (`AIza…`) is checked so the logger's pattern for it
     * covers every key the hub accepts.
     */
    HUB_YOUTUBE_API_KEY: z.string().regex(/^AIza[0-9A-Za-z_-]{35}$/).optional(),
    /**
     * Resend API key (secret, never logged) and the sender on a domain verified in Resend: both set,
     * the hub mails password resets and invitations. Neither: no mail at all. One without the other is refused. The key's shape
     * (`re_…`) is checked so the logger's pattern for it covers every key the hub accepts.
     */
    HUB_RESEND_API_KEY: z.string().regex(/^re_[A-Za-z0-9_]{16,200}$/).optional(),
    HUB_MAIL_FROM: mailFrom.optional(),
    /**
     * OAuth clients for signing in with Google and with Facebook (the secrets are never logged).
     * Each provider is on when both its id and secret are set, and off with neither; one without
     * the other is refused. The redirect URI to register is `<BETTER_AUTH_URL>/api/auth/callback/<provider>`.
     */
    HUB_GOOGLE_CLIENT_ID: oauthClientValue.optional(),
    HUB_GOOGLE_CLIENT_SECRET: oauthClientValue.optional(),
    HUB_FACEBOOK_CLIENT_ID: oauthClientValue.optional(),
    HUB_FACEBOOK_CLIENT_SECRET: oauthClientValue.optional(),
    /**
     * Where members ask for help and send feedback: an `https:` page (a Facebook page or group) or
     * a `mailto:` address, shown in the account menu and under the sign-in pages. Unset hides it.
     */
    HUB_SUPPORT_URL: SupportUrl.optional(),
    /**
     * Sentry DSN (`https://<key>@<host>/<project id>`): with it, request failures and crashes are
     * reported there, scrubbed (platform/error-reporting.ts). Unset: nothing leaves the hub.
     */
    HUB_SENTRY_DSN: sentryDsn.optional(),
    /** Seconds after posting at which a comment is checked for replies (see `replyCheckOffsets`). */
    HUB_REPLY_CHECK_OFFSETS: replyCheckOffsets.default([3600, 21_600, 86_400, 259_200]),
  })
  .superRefine((env, ctx) => {
    checkHubLlm(env, ctx);
    const required =
      env.HUB_ARTIFACT_STORE === 'disk'
        ? (['HUB_ARTIFACT_DIR'] as const)
        : (['HUB_S3_ENDPOINT', 'HUB_S3_BUCKET', 'HUB_S3_REGION', 'HUB_S3_ACCESS_KEY_ID', 'HUB_S3_SECRET_ACCESS_KEY'] as const);
    for (const name of required) {
      if (env[name] === undefined) ctx.addIssue({ code: 'custom', path: [name], message: `required with HUB_ARTIFACT_STORE=${env.HUB_ARTIFACT_STORE}` });
    }
    if (env.HUB_RESEND_API_KEY !== undefined && env.HUB_MAIL_FROM === undefined) {
      ctx.addIssue({ code: 'custom', path: ['HUB_MAIL_FROM'], message: 'required with HUB_RESEND_API_KEY' });
    }
    if (env.HUB_MAIL_FROM !== undefined && env.HUB_RESEND_API_KEY === undefined) {
      ctx.addIssue({ code: 'custom', path: ['HUB_RESEND_API_KEY'], message: 'required with HUB_MAIL_FROM' });
    }
    for (const [id, secret] of [
      ['HUB_GOOGLE_CLIENT_ID', 'HUB_GOOGLE_CLIENT_SECRET'],
      ['HUB_FACEBOOK_CLIENT_ID', 'HUB_FACEBOOK_CLIENT_SECRET'],
    ] as const) {
      if (env[id] !== undefined && env[secret] === undefined) ctx.addIssue({ code: 'custom', path: [secret], message: `required with ${id}` });
      if (env[secret] !== undefined && env[id] === undefined) ctx.addIssue({ code: 'custom', path: [id], message: `required with ${secret}` });
    }
    if (env.HUB_ACCESS_TEAM_DOMAIN !== undefined && env.HUB_ACCESS_AUD === undefined) {
      ctx.addIssue({ code: 'custom', path: ['HUB_ACCESS_AUD'], message: 'required with HUB_ACCESS_TEAM_DOMAIN' });
    }
    if (env.HUB_ACCESS_AUD !== undefined && env.HUB_ACCESS_TEAM_DOMAIN === undefined) {
      ctx.addIssue({ code: 'custom', path: ['HUB_ACCESS_TEAM_DOMAIN'], message: 'required with HUB_ACCESS_AUD' });
    }
  })
  .transform(
    ({
      HUB_TRUSTED_ORIGINS,
      HUB_WORKSPACE_LLM,
      HUB_POOL,
      HUB_GROUP_DISCOVERY,
      HUB_ARTIFACT_STORE,
      HUB_ARTIFACT_DIR,
      HUB_S3_ENDPOINT,
      HUB_S3_BUCKET,
      HUB_S3_REGION,
      HUB_S3_ACCESS_KEY_ID,
      HUB_S3_SECRET_ACCESS_KEY,
      HUB_FIRECRAWL_API_KEY,
      HUB_FIRECRAWL_URL,
      HUB_SERPER_API_KEY,
      HUB_RESEND_API_KEY,
      HUB_MAIL_FROM,
      HUB_GOOGLE_CLIENT_ID,
      HUB_GOOGLE_CLIENT_SECRET,
      HUB_FACEBOOK_CLIENT_ID,
      HUB_FACEBOOK_CLIENT_SECRET,
      HUB_OPS_TELEGRAM_BOT_TOKEN,
      HUB_OPS_TELEGRAM_CHAT_ID,
      HUB_SYSTEM_ADMINS,
      HUB_ACCESS_TEAM_DOMAIN,
      HUB_ACCESS_AUD,
      ...rest
    }) => ({
      ...withHubLlm(rest),
      HUB_TRUSTED_ORIGINS: HUB_TRUSTED_ORIGINS ?? [new URL(rest.BETTER_AUTH_URL).origin],
      WORKSPACE_LLM: HUB_WORKSPACE_LLM === 'on',
      POOL: HUB_POOL === 'on',
      GROUP_DISCOVERY: HUB_GROUP_DISCOVERY === 'on',
      /** Group discovery's paid search engine; null without a key. */
      SERPER_API_KEY: HUB_SERPER_API_KEY ?? null,
      /** The page reader of industry suggestions; null without a key. */
      FIRECRAWL: HUB_FIRECRAWL_API_KEY ? { baseUrl: HUB_FIRECRAWL_URL.replace(/\/+$/, ''), apiKey: HUB_FIRECRAWL_API_KEY } : null,
      /** Mail through Resend; null without it (the superRefine above guarantees both or neither). */
      MAIL: HUB_RESEND_API_KEY && HUB_MAIL_FROM ? ({ apiKey: HUB_RESEND_API_KEY, from: HUB_MAIL_FROM } satisfies MailConfig) : null,
      /** The sign-in providers that are on; a provider is null without its client (both or neither, as checked above). */
      SOCIAL: {
        google: HUB_GOOGLE_CLIENT_ID && HUB_GOOGLE_CLIENT_SECRET ? { clientId: HUB_GOOGLE_CLIENT_ID, clientSecret: HUB_GOOGLE_CLIENT_SECRET } : null,
        facebook: HUB_FACEBOOK_CLIENT_ID && HUB_FACEBOOK_CLIENT_SECRET ? { clientId: HUB_FACEBOOK_CLIENT_ID, clientSecret: HUB_FACEBOOK_CLIENT_SECRET } : null,
      } satisfies SocialConfig,
      /** Where operator notices go; null unless both the bot token and the chat are set. */
      OPS_TELEGRAM:
        HUB_OPS_TELEGRAM_BOT_TOKEN && HUB_OPS_TELEGRAM_CHAT_ID
          ? { apiRoot: rest.HUB_TELEGRAM_API_ROOT.replace(/\/+$/, ''), token: HUB_OPS_TELEGRAM_BOT_TOKEN, chatId: HUB_OPS_TELEGRAM_CHAT_ID }
          : null,
      /** User ids of the system admins; read only through `SYSTEM_ADMIN_CHECK`. */
      SYSTEM_ADMINS: new Set(HUB_SYSTEM_ADMINS ?? []) as ReadonlySet<string>,
      /** Cloudflare Access checked on `/api/system/*`; null when not configured (both or neither, as checked above). */
      ACCESS: HUB_ACCESS_TEAM_DOMAIN && HUB_ACCESS_AUD ? ({ teamDomain: HUB_ACCESS_TEAM_DOMAIN.toLowerCase(), aud: HUB_ACCESS_AUD } satisfies AccessConfig) : null,
      /** The checked artifact store settings; the superRefine above guarantees the fields. */
      ARTIFACT_STORE: (HUB_ARTIFACT_STORE === 'disk'
        ? { kind: 'disk', dir: HUB_ARTIFACT_DIR! }
        : {
            kind: 's3',
            endpoint: HUB_S3_ENDPOINT!,
            bucket: HUB_S3_BUCKET!,
            region: HUB_S3_REGION!,
            accessKeyId: HUB_S3_ACCESS_KEY_ID!,
            secretAccessKey: HUB_S3_SECRET_ACCESS_KEY!,
          }) as ArtifactStoreConfig,
    }),
  );

/** Cloudflare Access in front of `/api/system/*`. */
export interface AccessConfig {
  teamDomain: string;
  aud: string;
}

/** An OAuth client of a sign-in provider. */
export interface OAuthClientConfig {
  clientId: string;
  /** Secret: never logged or audited. */
  clientSecret: string;
}

export interface SocialConfig {
  google: OAuthClientConfig | null;
  facebook: OAuthClientConfig | null;
}

export interface MailConfig {
  /** Secret: never logged or audited. */
  apiKey: string;
  from: string;
}

export type ArtifactStoreConfig =
  | { kind: 'disk'; dir: string }
  | { kind: 's3'; endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string };

const migrateEnvSchema = z.object({
  MIGRATION_DATABASE_URL: postgresUrl,
  HUB_BACKUP_DIR: z.string().min(1),
});

/** `hub backup`: the same owner DSN and directory as `hub migrate` (pg_dump runs as hub_backup). */
const backupEnvSchema = migrateEnvSchema;

/** A login password `hub prestart` sets: printable ASCII, so it is stored as a SCRAM verifier unchanged by SASLprep. */
const loginPassword = z.string().regex(/^[\x21-\x7e]{1,200}$/);

/** A URL component decoded, or null when its percent-escapes are malformed. */
function decodedPart(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

/** Server, socket folder and database of a Postgres URL, without the credentials. */
function databaseOf(url: URL): string {
  return `${url.hostname}:${url.port}${url.pathname}?host=${url.searchParams.get('host') ?? ''}`;
}

/**
 * `hub prestart`: a superuser DSN for roles.sql, then everything `hub migrate` takes. hub_owner's
 * password is the one in MIGRATION_DATABASE_URL, so the two cannot disagree; both URLs must name
 * the same database, since roles.sql grants on the one it runs in.
 */
const prestartEnvSchema = migrateEnvSchema
  .extend({
    HUB_ADMIN_DATABASE_URL: postgresUrl,
    HUB_APP_PASSWORD: loginPassword,
    HUB_SYSTEM_PASSWORD: loginPassword,
  })
  .superRefine((env, ctx) => {
    const owner = new URL(env.MIGRATION_DATABASE_URL);
    if (decodedPart(owner.username) !== 'hub_owner' || !loginPassword.safeParse(decodedPart(owner.password)).success) {
      ctx.addIssue({ code: 'custom', path: ['MIGRATION_DATABASE_URL'], message: 'hub_owner with a printable ASCII password' });
    }
    if (databaseOf(owner) !== databaseOf(new URL(env.HUB_ADMIN_DATABASE_URL))) {
      ctx.addIssue({ code: 'custom', path: ['HUB_ADMIN_DATABASE_URL'], message: 'the same server and database as MIGRATION_DATABASE_URL' });
    }
  })
  .transform((env) => ({ ...env, HUB_OWNER_PASSWORD: decodedPart(new URL(env.MIGRATION_DATABASE_URL).password)! }));

/** `hub system check-secrets`: reads every secret across workspaces with the KEK (hub_system). */
const checkSecretsEnvSchema = z.object({
  SYSTEM_DATABASE_URL: postgresUrl,
  HUB_KEK: kek,
});

/** Operator commands that write cross-tenant data (`hub system ...`) need only the hub_system DSN. */
const systemEnvSchema = z.object({
  SYSTEM_DATABASE_URL: postgresUrl,
});

/**
 * `hub system users reset-link`: the hub_system DSN, and the hub's auth secret and URL, so the token
 * is stored as the hub that takes it expects.
 */
const resetLinkEnvSchema = z.object({
  SYSTEM_DATABASE_URL: postgresUrl,
  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: httpUrl,
});

/** Operator commands that touch one workspace (`hub import-sqlite`, `hub cutover`) run as hub_app, under RLS. */
const tenantCliEnvSchema = z.object({
  DATABASE_URL: postgresUrl,
});

/** `hub eval leads --provider`: reads a stored provider and its key (hub_app, under RLS). */
const evalCliEnvSchema = z
  .object({
    DATABASE_URL: postgresUrl,
    HUB_KEK: kek,
    HUB_LLM_BASE_URL: httpUrl.optional(),
    HUB_OLLAMA_URL: httpUrl.optional(),
    HUB_LLM_ALLOWED_HOSTS: allowedTargetList.optional(),
  })
  .transform(({ HUB_LLM_ALLOWED_HOSTS, HUB_LLM_BASE_URL, HUB_OLLAMA_URL, ...rest }) => ({
    ...rest,
    LLM_ALLOWED_HOSTS: llmAllowedHosts(HUB_LLM_ALLOWED_HOSTS, [HUB_LLM_BASE_URL, HUB_OLLAMA_URL]),
  }));

/** `hub eval leads --hub-llm`: the hub's own provider (`HUB_LLM_*`), checked exactly as the hub checks it. */
const hubLlmCliEnvSchema = z.object(hubLlmEnv).superRefine(checkHubLlm).transform(hubLlm);

/**
 * `hub llm check`: the hub's own provider (`HUB_LLM_*`) and the LLM allow list, both checked and
 * built exactly as the running hub builds them, so the check calls what the hub would call.
 */
const llmCheckEnvSchema = z
  .object({ ...hubLlmEnv, HUB_LLM_ALLOWED_HOSTS: allowedTargetList.optional() })
  .superRefine(checkHubLlm)
  .transform((env) => {
    const { HUB_LLM, LLM_ALLOWED_HOSTS } = withHubLlm(env);
    return { HUB_LLM, LLM_ALLOWED_HOSTS };
  });

export type RuntimeConfig = z.infer<typeof runtimeEnvSchema>;
export type EvalCliConfig = z.infer<typeof evalCliEnvSchema>;
export type LlmCheckConfig = z.infer<typeof llmCheckEnvSchema>;
export type TenantCliConfig = z.infer<typeof tenantCliEnvSchema>;
export type MigrateConfig = z.infer<typeof migrateEnvSchema>;
export type SystemConfig = z.infer<typeof systemEnvSchema>;
export type BackupConfig = z.infer<typeof backupEnvSchema>;
export type PrestartConfig = z.infer<typeof prestartEnvSchema>;
export type CheckSecretsConfig = z.infer<typeof checkSecretsEnvSchema>;
export type ResetLinkConfig = z.infer<typeof resetLinkEnvSchema>;
export type Env = Record<string, string | undefined>;

/**
 * One wrong variable: its name and why, never its value. `message` is `missing`, `invalid`, or a
 * reason the hub states itself (`required with HUB_RESEND_API_KEY`).
 */
export interface ConfigIssue {
  name: string;
  message: string;
}

export class ConfigError extends Error {
  readonly variables: string[];
  readonly issues: ConfigIssue[];
  constructor(message: string, variables: string[], issues?: ConfigIssue[]) {
    super(message);
    this.name = 'ConfigError';
    this.variables = variables;
    this.issues = issues ?? variables.map((name) => ({ name, message: 'invalid' }));
  }
}

/** Treat empty strings as unset, so `FOO=` in a .env file reads as "missing", not "invalid". */
function present(env: Env): Env {
  return Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ''));
}

function parseEnv<S extends z.ZodType>(schema: S, env: Env, label: string): z.infer<S> {
  const input = present(env);
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  // Only variable names and a generic reason: zod messages could contain the received value.
  const problems = new Map<string, string>();
  const issues = new Map<string, string>();
  for (const issue of result.error.issues) {
    const name = String(issue.path[0] ?? '(root)');
    if (problems.has(name)) continue;
    const reason = input[name] === undefined ? 'missing' : 'invalid';
    problems.set(name, reason);
    // A custom issue's message is the hub's own words (refinements, cross-variable rules); any
    // other could quote the value.
    issues.set(name, issue.code === 'custom' && issue.message ? issue.message : reason);
  }
  const detail = [...problems].map(([name, reason]) => `${name} (${reason})`).join(', ');
  throw new ConfigError(`${label}: ${detail}`, [...problems.keys()], [...issues].map(([name, message]) => ({ name, message })));
}

export function loadRuntimeConfig(env: Env = process.env): RuntimeConfig {
  if (env.MIGRATION_DATABASE_URL !== undefined) {
    throw new ConfigError(
      'Refusing to start: MIGRATION_DATABASE_URL must only be given to `hub migrate`, never to the hub process',
      ['MIGRATION_DATABASE_URL'],
    );
  }
  return parseEnv(runtimeEnvSchema, withKekFile(env), 'Invalid hub environment');
}

/**
 * `HUB_KEK_FILE` (a Docker/compose secret mount) supplies the KEK when `HUB_KEK` is unset, so the
 * key never has to sit in the container environment. Setting both is ambiguous and refused.
 */
function withKekFile(env: Env): Env {
  const file = env.HUB_KEK_FILE;
  if (!file) return env;
  if (env.HUB_KEK) throw new ConfigError('Set either HUB_KEK or HUB_KEK_FILE, not both', ['HUB_KEK', 'HUB_KEK_FILE']);
  let value: string;
  try {
    value = readFileSync(file, 'utf8').trim();
  } catch {
    throw new ConfigError('Invalid hub environment: HUB_KEK_FILE (unreadable)', ['HUB_KEK_FILE']);
  }
  return { ...env, HUB_KEK: value };
}

export function loadSystemConfig(env: Env = process.env): SystemConfig {
  return parseEnv(systemEnvSchema, env, 'Invalid `hub system` environment');
}

export function loadResetLinkConfig(env: Env = process.env): ResetLinkConfig {
  return parseEnv(resetLinkEnvSchema, env, 'Invalid `hub system users reset-link` environment');
}

export function loadTenantCliConfig(env: Env = process.env): TenantCliConfig {
  return parseEnv(tenantCliEnvSchema, env, 'Invalid `hub import-sqlite`/`hub cutover` environment');
}

export function loadEvalCliConfig(env: Env = process.env): EvalCliConfig {
  return parseEnv(evalCliEnvSchema, withKekFile(env), 'Invalid `hub eval leads --provider` environment');
}

/** null when neither `HUB_LLM_KIND` nor the deprecated `HUB_OLLAMA_URL` is set. */
export function loadHubLlmCliConfig(env: Env = process.env): HubLlmConfig | null {
  return parseEnv(hubLlmCliEnvSchema, env, 'Invalid `hub eval leads --hub-llm` environment');
}

/** `HUB_LLM` is null when neither `HUB_LLM_KIND` nor the deprecated `HUB_OLLAMA_URL` is set. */
export function loadLlmCheckConfig(env: Env = process.env): LlmCheckConfig {
  return parseEnv(llmCheckEnvSchema, env, 'Invalid `hub llm check` environment');
}

export function loadMigrateConfig(env: Env = process.env): MigrateConfig {
  return parseEnv(migrateEnvSchema, env, 'Invalid `hub migrate` environment');
}

export function loadBackupConfig(env: Env = process.env): BackupConfig {
  return parseEnv(backupEnvSchema, env, 'Invalid `hub backup` environment');
}

export function loadPrestartConfig(env: Env = process.env): PrestartConfig {
  return parseEnv(prestartEnvSchema, env, 'Invalid `hub prestart` environment');
}

export function loadCheckSecretsConfig(env: Env = process.env): CheckSecretsConfig {
  return parseEnv(checkSecretsEnvSchema, withKekFile(env), 'Invalid `hub system check-secrets` environment');
}

export interface ExitIo {
  exit(code: number): never;
  stderr(line: string): void;
}

const processIo: ExitIo = {
  exit: (code) => process.exit(code),
  stderr: (line) => process.stderr.write(`${line}\n`),
};

/** Load config at startup; on a ConfigError print the message (names only) and exit with 1. */
export function loadOrExit<T>(load: (env: Env) => T, env: Env = process.env, io: ExitIo = processIo): T {
  try {
    return load(env);
  } catch (err) {
    if (err instanceof ConfigError) {
      io.stderr(err.message);
      return io.exit(1);
    }
    throw err;
  }
}
