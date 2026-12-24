import { pino, stdSerializers, type DestinationStream, type Level, type Logger } from 'pino';

export type { Logger } from 'pino';

const CENSOR = '[Redacted]';

/**
 * Secrets that hide inside free text (error messages, stacks, URLs), where path-based `redact`
 * cannot reach: Telegram bot URLs carry the token as `bot<id>:<secret>`, LLM keys look like `sk-…`,
 * Firecrawl keys like `fc-…`, Resend keys like `re_…`, Google API keys like `AIza…`, the hub's own
 * API keys like `gfk_…`.
 */
const SECRET_PATTERNS: readonly RegExp[] = [/bot\d+:[A-Za-z0-9_-]+/g, /sk-[A-Za-z0-9_-]+/g, /\bfc-[A-Za-z0-9]{16,}/g, /\bre_[A-Za-z0-9_]{16,}/g, /\bAIza[0-9A-Za-z_-]{35}/g, /\bgfk_[A-Za-z0-9_-]{8,}/g];

/** Keys whose values are always secret, wherever they appear in a log object. */
const SENSITIVE_KEYS = new Set(['token', 'apikey', 'authorization', 'cookie', 'set-cookie', 'password', 'secret', 'clientsecret']);

/** Path-based redaction (fast path, handled by pino before serialization). */
const REDACT_PATHS = [
  'token',
  'apiKey',
  'authorization',
  'cookie',
  'password',
  '*.token',
  '*.apiKey',
  '*.authorization',
  '*.cookie',
  '*.password',
  '*.headers.authorization',
  '*.headers.cookie',
  'err.config.headers.*',
  'error.config.headers.*',
];

export function scrubString(value: string): string {
  let out = value;
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, CENSOR);
  return out;
}

/**
 * Deep copy with secret-looking substrings replaced and sensitive keys masked at any depth.
 * Errors are serialized first so message, stack and nested causes are covered.
 */
export function scrubDeep(value: unknown, ancestors: Set<object> = new Set()): unknown {
  if (typeof value === 'string') return scrubString(value);
  if (value === null || typeof value !== 'object') return value;
  if (ancestors.has(value)) return '[Circular]';
  ancestors.add(value);
  try {
    const source: object = value instanceof Error ? stdSerializers.err(value) : value;
    if (Array.isArray(source)) return source.map((item) => scrubDeep(item, ancestors));
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(source)) {
      out[key] = SENSITIVE_KEYS.has(key.toLowerCase()) && inner != null ? CENSOR : scrubDeep(inner, ancestors);
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

export interface LoggerOptions {
  level?: Level;
  name?: string;
  /** Defaults to stdout; tests pass an in-memory stream. */
  destination?: DestinationStream;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  return pino(
    {
      level: options.level ?? 'info',
      name: options.name ?? 'hub',
      redact: { paths: REDACT_PATHS, censor: CENSOR },
      serializers: {
        err: (err: unknown) => scrubDeep(err),
        error: (err: unknown) => scrubDeep(err),
      },
      formatters: {
        log: (object) => scrubDeep(object) as Record<string, unknown>,
      },
      hooks: {
        // The message string and printf-style arguments bypass formatters.log, so scrub them here.
        // Objects and errors are left to formatters.log and the err serializer.
        logMethod(args, method) {
          const scrubbed = args.map((arg) => (typeof arg === 'string' ? scrubString(arg) : arg));
          return method.apply(this, scrubbed as Parameters<typeof method>);
        },
      },
    },
    options.destination,
  );
}
