import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  loadMigrateConfig,
  loadEvalCliConfig,
  loadHubLlmCliConfig,
  loadOrExit,
  loadPrestartConfig,
  loadRuntimeConfig,
  loadSystemConfig,
  type Env,
  type ExitIo,
} from '../../src/platform/config.ts';

const kek = randomBytes(32).toString('base64');

function runtimeEnv(overrides: Env = {}): Env {
  return {
    DATABASE_URL: 'postgres://hub_app:app-pw-not-real@localhost:5432/hub',
    SYSTEM_DATABASE_URL: 'postgres://hub_system:sys-pw-not-real@localhost:5432/hub',
    HUB_KEK: kek,
    BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
    BETTER_AUTH_URL: 'http://localhost:3000',
    HUB_ARTIFACT_DIR: '/tmp/hub-artifacts',
    ...overrides,
  };
}

class Exited extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`exit ${code}`);
    this.code = code;
  }
}

function capture(): { io: ExitIo; lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    io: {
      exit: (code) => {
        throw new Exited(code);
      },
      stderr: (line) => lines.push(line),
    },
  };
}

describe('runtime config', () => {
  it('parses a complete environment', () => {
    const config = loadRuntimeConfig(runtimeEnv());
    expect(config.HUB_KEK).toHaveLength(32);
    expect(config.DB_POOL_MAX).toBe(20);
    expect(config.DB_WORKER_POOL_MAX).toBe(5);
    expect(config.HUB_WEB_DIR).toBeUndefined();
    expect(config.HUB_TRUSTED_ORIGINS).toEqual([new URL(runtimeEnv().BETTER_AUTH_URL!).origin]);
  });

  it('accepts a list of trusted origins and refuses paths or wildcards', () => {
    const config = loadRuntimeConfig(runtimeEnv({ HUB_TRUSTED_ORIGINS: 'https://a.example, http://localhost:5173' }));
    expect(config.HUB_TRUSTED_ORIGINS).toEqual(['https://a.example', 'http://localhost:5173']);
    for (const bad of ['*', 'https://a.example/path', 'a.example']) {
      expect(() => loadRuntimeConfig(runtimeEnv({ HUB_TRUSTED_ORIGINS: bad }))).toThrow(/HUB_TRUSTED_ORIGINS \(invalid\)/);
    }
  });

  it('exits naming HUB_KEK when it is missing, without printing any value', () => {
    const { io, lines } = capture();
    const env = runtimeEnv({ HUB_KEK: undefined });
    expect(() => loadOrExit(loadRuntimeConfig, env, io)).toThrow(Exited);
    expect(lines.join('\n')).toContain('HUB_KEK (missing)');
    expect(lines.join('\n')).not.toContain('app-pw-not-real');
  });

  it('reports an invalid KEK by name only', () => {
    const { io, lines } = capture();
    expect(() => loadOrExit(loadRuntimeConfig, runtimeEnv({ HUB_KEK: 'c2hvcnQ=' }), io)).toThrow(Exited);
    expect(lines.join('\n')).toContain('HUB_KEK (invalid)');
    expect(lines.join('\n')).not.toContain('c2hvcnQ=');
  });

  it('treats an empty variable as missing', () => {
    expect(() => loadRuntimeConfig(runtimeEnv({ DATABASE_URL: '' }))).toThrow(/DATABASE_URL \(missing\)/);
  });

  it('refuses to run with MIGRATION_DATABASE_URL present', () => {
    const env = runtimeEnv({ MIGRATION_DATABASE_URL: 'postgres://hub_owner:owner-pw-not-real@localhost/hub' });
    let error: unknown;
    try {
      loadRuntimeConfig(env);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).variables).toEqual(['MIGRATION_DATABASE_URL']);
    expect((error as Error).message).not.toContain('owner-pw-not-real');
  });
});

describe('page reader settings', () => {
  it('reads no link without a Firecrawl key', () => {
    expect(loadRuntimeConfig(runtimeEnv()).FIRECRAWL).toBeNull();
  });

  it('keeps the key and the API root, and strips the raw variables', () => {
    const config = loadRuntimeConfig(runtimeEnv({ HUB_FIRECRAWL_API_KEY: 'fc-secret', HUB_FIRECRAWL_URL: 'http://firecrawl.test:3002/' }));
    expect(config.FIRECRAWL).toEqual({ baseUrl: 'http://firecrawl.test:3002', apiKey: 'fc-secret' });
    expect(loadRuntimeConfig(runtimeEnv({ HUB_FIRECRAWL_API_KEY: 'fc-secret' })).FIRECRAWL?.baseUrl).toBe('https://api.firecrawl.dev');
    expect(config).not.toHaveProperty('HUB_FIRECRAWL_API_KEY');
  });

  it('refuses an API root that is not http(s), naming only the variable', () => {
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_FIRECRAWL_API_KEY: 'fc-secret', HUB_FIRECRAWL_URL: 'file:///etc' }))).toThrow(/HUB_FIRECRAWL_URL \(invalid\)/);
  });
});

describe('mail settings', () => {
  // A fake key of Resend's shape; not a real credential.
  const key = 're_FakeKeyForTests_0000000000';

  it('sends no mail without a Resend key', () => {
    expect(loadRuntimeConfig(runtimeEnv()).MAIL).toBeNull();
    expect(loadRuntimeConfig(runtimeEnv({ HUB_RESEND_API_KEY: '', HUB_MAIL_FROM: '' })).MAIL).toBeNull();
  });

  it('keeps the key and the sender, and strips the raw variables', () => {
    const config = loadRuntimeConfig(runtimeEnv({ HUB_RESEND_API_KEY: key, HUB_MAIL_FROM: 'Gom Feed <no-reply@mail.example.com>' }));
    expect(config.MAIL).toEqual({ apiKey: key, from: 'Gom Feed <no-reply@mail.example.com>' });
    expect(config).not.toHaveProperty('HUB_RESEND_API_KEY');
    expect(loadRuntimeConfig(runtimeEnv({ HUB_RESEND_API_KEY: key, HUB_MAIL_FROM: 'no-reply@mail.example.com' })).MAIL?.from).toBe('no-reply@mail.example.com');
  });

  it('refuses one variable without the other, naming only the missing one', () => {
    let error: unknown;
    try {
      loadRuntimeConfig(runtimeEnv({ HUB_RESEND_API_KEY: key }));
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).variables).toEqual(['HUB_MAIL_FROM']);
    expect((error as Error).message).not.toContain(key);
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_MAIL_FROM: 'no-reply@mail.example.com' }))).toThrow(/HUB_RESEND_API_KEY/);
  });

  it('refuses a key not shaped like a Resend key, and a sender that could carry a header', () => {
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_RESEND_API_KEY: 'sk-not-resend-000000', HUB_MAIL_FROM: 'a@b.co' }))).toThrow(/HUB_RESEND_API_KEY \(invalid\)/);
    for (const bad of ['not-an-address', 'Gom <a@b.co>\r\nBcc: x@y.co', 'Gom <a@b>', '<a@b.co>']) {
      expect(() => loadRuntimeConfig(runtimeEnv({ HUB_RESEND_API_KEY: key, HUB_MAIL_FROM: bad }))).toThrow(/HUB_MAIL_FROM \(invalid\)/);
    }
  });
});

describe('social sign-in settings', () => {
  // Fake client values of the providers' shapes; not real credentials.
  const google = { HUB_GOOGLE_CLIENT_ID: '1234567890-abc.apps.googleusercontent.com', HUB_GOOGLE_CLIENT_SECRET: 'GOCSPX-FakeSecretForTests000' };
  const facebook = { HUB_FACEBOOK_CLIENT_ID: '1234567890123456', HUB_FACEBOOK_CLIENT_SECRET: 'facebook-secret-for-tests' };

  it('turns no provider on without its client', () => {
    expect(loadRuntimeConfig(runtimeEnv()).SOCIAL).toEqual({ google: null, facebook: null });
    expect(loadRuntimeConfig(runtimeEnv({ HUB_GOOGLE_CLIENT_ID: '', HUB_GOOGLE_CLIENT_SECRET: '' })).SOCIAL.google).toBeNull();
  });

  it('turns each provider on by its own pair, and strips the raw variables', () => {
    const config = loadRuntimeConfig(runtimeEnv(google));
    expect(config.SOCIAL).toEqual({ google: { clientId: google.HUB_GOOGLE_CLIENT_ID, clientSecret: google.HUB_GOOGLE_CLIENT_SECRET }, facebook: null });
    expect(config).not.toHaveProperty('HUB_GOOGLE_CLIENT_SECRET');
    const both = loadRuntimeConfig(runtimeEnv({ ...google, ...facebook }));
    expect(both.SOCIAL.facebook).toEqual({ clientId: facebook.HUB_FACEBOOK_CLIENT_ID, clientSecret: facebook.HUB_FACEBOOK_CLIENT_SECRET });
  });

  it('refuses an id without its secret and the reverse, naming only the missing one', () => {
    let error: unknown;
    try {
      loadRuntimeConfig(runtimeEnv({ HUB_FACEBOOK_CLIENT_SECRET: facebook.HUB_FACEBOOK_CLIENT_SECRET }));
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).variables).toEqual(['HUB_FACEBOOK_CLIENT_ID']);
    expect((error as Error).message).not.toContain(facebook.HUB_FACEBOOK_CLIENT_SECRET);
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_GOOGLE_CLIENT_ID: google.HUB_GOOGLE_CLIENT_ID }))).toThrow(/HUB_GOOGLE_CLIENT_SECRET/);
  });

  it('refuses a value with spaces or line breaks', () => {
    expect(() => loadRuntimeConfig(runtimeEnv({ ...google, HUB_GOOGLE_CLIENT_SECRET: 'two words' }))).toThrow(/HUB_GOOGLE_CLIENT_SECRET \(invalid\)/);
  });
});

describe('agent and artifact settings', () => {
  const s3 = {
    HUB_ARTIFACT_STORE: 's3',
    HUB_ARTIFACT_DIR: undefined,
    HUB_S3_ENDPOINT: 'https://s3.example.test',
    HUB_S3_BUCKET: 'hub-artifacts',
    HUB_S3_REGION: 'auto',
    HUB_S3_ACCESS_KEY_ID: 'AKID',
    HUB_S3_SECRET_ACCESS_KEY: 'not-a-real-key',
  };

  it('defaults to the disk store and a minimum agent version', () => {
    const config = loadRuntimeConfig(runtimeEnv());
    expect(config.ARTIFACT_STORE).toEqual({ kind: 'disk', dir: '/tmp/hub-artifacts' });
    expect(config.HUB_MIN_AGENT_VERSION).toBe('0.1.0');
    expect(config.HUB_AGENT_AUTH_LIMIT_PER_MINUTE).toBe(20);
  });

  it('needs HUB_ARTIFACT_DIR with the disk store', () => {
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_ARTIFACT_DIR: undefined }))).toThrow(/HUB_ARTIFACT_DIR/);
  });

  it('builds the s3 settings and names each missing variable', () => {
    expect(loadRuntimeConfig(runtimeEnv(s3)).ARTIFACT_STORE).toEqual({
      kind: 's3',
      endpoint: 'https://s3.example.test',
      bucket: 'hub-artifacts',
      region: 'auto',
      accessKeyId: 'AKID',
      secretAccessKey: 'not-a-real-key',
    });
    expect(() => loadRuntimeConfig(runtimeEnv({ ...s3, HUB_S3_BUCKET: undefined }))).toThrow(/HUB_S3_BUCKET/);
    let message = '';
    try {
      loadRuntimeConfig(runtimeEnv({ ...s3, HUB_S3_REGION: undefined }));
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/HUB_S3_REGION/);
    expect(message).not.toContain('not-a-real-key');
  });

  it('refuses invalid values', () => {
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_ARTIFACT_STORE: 'ftp' }))).toThrow(/HUB_ARTIFACT_STORE \(invalid\)/);
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_MIN_AGENT_VERSION: 'latest' }))).toThrow(/HUB_MIN_AGENT_VERSION \(invalid\)/);
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_AGENT_AUTH_LIMIT_PER_MINUTE: '0' }))).toThrow(/HUB_AGENT_AUTH_LIMIT_PER_MINUTE \(invalid\)/);
    expect(() => loadRuntimeConfig(runtimeEnv({ ...s3, HUB_S3_BUCKET: 'Bad_Bucket' }))).toThrow(/HUB_S3_BUCKET \(invalid\)/);
    expect(() => loadRuntimeConfig(runtimeEnv({ ...s3, HUB_S3_ENDPOINT: 'http://s3.example.test' }))).toThrow(/HUB_S3_ENDPOINT \(invalid\)/);
  });

  it('reads the reply check offsets: default, a custom list, off, and refuses bad lists', () => {
    expect(loadRuntimeConfig(runtimeEnv()).HUB_REPLY_CHECK_OFFSETS).toEqual([3600, 21_600, 86_400, 259_200]);
    expect(loadRuntimeConfig(runtimeEnv({ HUB_REPLY_CHECK_OFFSETS: ' 60, 120 ' })).HUB_REPLY_CHECK_OFFSETS).toEqual([60, 120]);
    expect(loadRuntimeConfig(runtimeEnv({ HUB_REPLY_CHECK_OFFSETS: 'OFF' })).HUB_REPLY_CHECK_OFFSETS).toEqual([]);
    for (const bad of ['120,60', '60,60', '0', '1,2,3,4,5', '259201', 'soon', '60,']) {
      expect(() => loadRuntimeConfig(runtimeEnv({ HUB_REPLY_CHECK_OFFSETS: bad }))).toThrow(/HUB_REPLY_CHECK_OFFSETS \(invalid\)/);
    }
  });
});

describe('migrate config', () => {
  it('needs only the owner DSN and the backup dir', () => {
    const config = loadMigrateConfig({
      MIGRATION_DATABASE_URL: 'postgres://hub_owner:x@localhost/hub',
      HUB_BACKUP_DIR: '/tmp/backups',
    });
    expect(config.HUB_BACKUP_DIR).toBe('/tmp/backups');
  });

  it('names missing variables', () => {
    expect(() => loadMigrateConfig({})).toThrow(/MIGRATION_DATABASE_URL \(missing\).*HUB_BACKUP_DIR \(missing\)/);
  });
});

describe('prestart config', () => {
  const env: Env = {
    HUB_ADMIN_DATABASE_URL: 'postgres://postgres:admin-pw@localhost:55432/hub?host=/tmp/gomfeed-run',
    MIGRATION_DATABASE_URL: 'postgres://hub_owner:owner%2Fpw@localhost:55432/hub?host=/tmp/gomfeed-run',
    HUB_APP_PASSWORD: 'app-pw',
    HUB_SYSTEM_PASSWORD: 'system-pw',
    HUB_BACKUP_DIR: '/tmp/backups',
  };

  it('takes hub_owner password from the owner DSN and accepts unix socket DSNs', () => {
    const config = loadPrestartConfig(env);
    expect(config.HUB_OWNER_PASSWORD).toBe('owner/pw');
    expect(config.HUB_APP_PASSWORD).toBe('app-pw');
    expect(config.HUB_ADMIN_DATABASE_URL).toBe(env.HUB_ADMIN_DATABASE_URL);
  });

  it('refuses an owner DSN for another role or without a password, and passwords outside printable ASCII', () => {
    for (const url of ['postgres://hub_app:x@localhost/hub', 'postgres://hub_owner@localhost/hub', 'postgres://hub_owner:a%20b@localhost/hub']) {
      expect(() => loadPrestartConfig({ ...env, MIGRATION_DATABASE_URL: url }), url).toThrow(/MIGRATION_DATABASE_URL \(invalid\)/);
    }
    expect(() => loadPrestartConfig({ ...env, MIGRATION_DATABASE_URL: 'postgres://hub_owner:a%zzb@localhost/hub' })).toThrow(
      /MIGRATION_DATABASE_URL \(invalid\)/,
    );
    for (const password of ['two words', 'mật-khẩu']) {
      expect(() => loadPrestartConfig({ ...env, HUB_APP_PASSWORD: password }), password).toThrow(/HUB_APP_PASSWORD \(invalid\)/);
    }
  });

  it('names missing variables without echoing any value', () => {
    expect(() => loadPrestartConfig({ MIGRATION_DATABASE_URL: env.MIGRATION_DATABASE_URL })).toThrow(
      /HUB_BACKUP_DIR \(missing\).*HUB_ADMIN_DATABASE_URL \(missing\).*HUB_APP_PASSWORD \(missing\).*HUB_SYSTEM_PASSWORD \(missing\)/,
    );
    expect(() => loadPrestartConfig({ ...env, HUB_SYSTEM_PASSWORD: 'has space' })).toThrow(/^(?![\s\S]*(has space|owner%2Fpw))[\s\S]*HUB_SYSTEM_PASSWORD \(invalid\)/);
  });

  it('refuses an admin URL on another database, server or socket than the owner URL', () => {
    for (const url of [
      'postgres://postgres:admin-pw@localhost:55432/postgres?host=/tmp/gomfeed-run',
      'postgres://postgres:admin-pw@localhost:5432/hub?host=/tmp/gomfeed-run',
      'postgres://postgres:admin-pw@localhost:55432/hub?host=/tmp/other',
      'postgres://postgres:admin-pw@db:55432/hub',
    ]) {
      expect(() => loadPrestartConfig({ ...env, HUB_ADMIN_DATABASE_URL: url }), url).toThrow(/HUB_ADMIN_DATABASE_URL \(invalid\)/);
    }
  });
});

describe('KEK from a secret file', () => {
  function withKekFile(content: string, fn: (file: string) => void) {
    const dir = mkdtempSync(path.join(tmpdir(), 'hub-kek-'));
    const file = path.join(dir, 'hub_kek');
    writeFileSync(file, content);
    try {
      fn(file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('reads HUB_KEK_FILE when HUB_KEK is unset, ignoring the trailing newline', () => {
    withKekFile(`${kek}\n`, (file) => {
      const config = loadRuntimeConfig(runtimeEnv({ HUB_KEK: undefined, HUB_KEK_FILE: file }));
      expect(config.HUB_KEK.equals(Buffer.from(kek, 'base64'))).toBe(true);
    });
  });

  it('treats the empty HUB_KEK and HUB_KEK_FILE that compose passes for unset variables as unset', () => {
    withKekFile(kek, (file) => {
      const config = loadRuntimeConfig(runtimeEnv({ HUB_KEK: '', HUB_KEK_FILE: file }));
      expect(config.HUB_KEK.equals(Buffer.from(kek, 'base64'))).toBe(true);
    });
    expect(loadRuntimeConfig(runtimeEnv({ HUB_KEK_FILE: '' })).HUB_KEK).toHaveLength(32);
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_KEK: '', HUB_KEK_FILE: '' }))).toThrow(/HUB_KEK \(missing\)/);
  });

  it('refuses both variables at once and an unreadable or invalid file, without echoing the key', () => {
    withKekFile('not-a-key', (file) => {
      expect(() => loadRuntimeConfig(runtimeEnv({ HUB_KEK_FILE: file }))).toThrow(/either HUB_KEK or HUB_KEK_FILE/);
      expect(() => loadRuntimeConfig(runtimeEnv({ HUB_KEK: undefined, HUB_KEK_FILE: file }))).toThrow(/HUB_KEK \(invalid\)/);
    });
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_KEK: undefined, HUB_KEK_FILE: '/nonexistent/hub_kek' }))).toThrow(
      /HUB_KEK_FILE \(unreadable\)/,
    );
  });
});

describe('system config', () => {
  it('needs only the hub_system DSN', () => {
    expect(loadSystemConfig({ SYSTEM_DATABASE_URL: 'postgres://hub_system:x@localhost/hub' }).SYSTEM_DATABASE_URL).toContain('hub_system');
    expect(() => loadSystemConfig({ DATABASE_URL: 'postgres://hub_app:x@localhost/hub' })).toThrow(/SYSTEM_DATABASE_URL \(missing\)/);
  });
});

describe('LLM allowed hosts', () => {
  it('always allows the origin of HUB_OLLAMA_URL and adds the operator list, normalized', () => {
    expect(loadRuntimeConfig(runtimeEnv()).LLM_ALLOWED_HOSTS).toEqual([]);
    const config = loadRuntimeConfig(
      runtimeEnv({ HUB_OLLAMA_URL: 'http://Ollama.LAN:11434/', HUB_LLM_ALLOWED_HOSTS: ' https://VLLM.internal, [::1]:8080 , vllm.lan:8000,' }),
    );
    expect(config.LLM_ALLOWED_HOSTS).toEqual(['https://vllm.internal', '[::1]:8080', 'vllm.lan:8000', 'http://ollama.lan:11434']);
    expect(loadRuntimeConfig(runtimeEnv({ HUB_LLM_ALLOWED_HOSTS: '' })).LLM_ALLOWED_HOSTS).toEqual([]);
  });

  it('refuses an entry that is not an origin or host:port', () => {
    for (const entry of ['http://x.example/path', 'a b', 'vllm.internal', '127.0.0.1', 'http://x.example?q']) {
      expect(() => loadRuntimeConfig(runtimeEnv({ HUB_LLM_ALLOWED_HOSTS: entry }))).toThrow(/HUB_LLM_ALLOWED_HOSTS \(invalid\)/);
    }
  });

  it('gives `hub eval leads --provider` the same list, with only the hub_app DSN and the KEK', () => {
    const config = loadEvalCliConfig({ DATABASE_URL: 'postgres://hub_app:x@localhost/hub', HUB_KEK: kek, HUB_OLLAMA_URL: 'http://127.0.0.1:11434' });
    expect(config.LLM_ALLOWED_HOSTS).toEqual(['http://127.0.0.1:11434']);
    expect(() => loadEvalCliConfig({ DATABASE_URL: 'postgres://hub_app:x@localhost/hub' })).toThrow(/HUB_KEK \(missing\)/);
  });
});

describe('support link', () => {
  it('is unset when missing or empty', () => {
    expect(loadRuntimeConfig(runtimeEnv()).HUB_SUPPORT_URL).toBeUndefined();
    expect(loadRuntimeConfig(runtimeEnv({ HUB_SUPPORT_URL: '' })).HUB_SUPPORT_URL).toBeUndefined();
  });

  it.each(['https://support.example.com/gomfeed', 'mailto:help@example.com'])('takes %s', (value) => {
    expect(loadRuntimeConfig(runtimeEnv({ HUB_SUPPORT_URL: value })).HUB_SUPPORT_URL).toBe(value);
  });

  it.each(['http://support.example.com/gomfeed', 'javascript:alert(1)', 'support.example.com/gomfeed', 'mailto:nobody'])(
    'refuses to start with %s, naming only the variable',
    (value) => {
      expect(() => loadRuntimeConfig(runtimeEnv({ HUB_SUPPORT_URL: value }))).toThrow(/^Invalid hub environment: HUB_SUPPORT_URL \(invalid\)$/);
    },
  );
});

describe('error reporting', () => {
  it('is off when the DSN is missing or empty', () => {
    expect(loadRuntimeConfig(runtimeEnv()).HUB_SENTRY_DSN).toBeUndefined();
    expect(loadRuntimeConfig(runtimeEnv({ HUB_SENTRY_DSN: '' })).HUB_SENTRY_DSN).toBeUndefined();
  });

  it('takes a Sentry DSN', () => {
    const dsn = 'https://0123456789abcdef0123456789abcdef@o12345.ingest.de.sentry.io/678901';
    expect(loadRuntimeConfig(runtimeEnv({ HUB_SENTRY_DSN: dsn })).HUB_SENTRY_DSN).toBe(dsn);
  });

  it.each([
    'http://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/1',
    'https://o1.ingest.sentry.io/1',
    'https://0123456789abcdef0123456789abcdef:secret@o1.ingest.sentry.io/1',
    'https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/',
    'not a dsn',
  ])('refuses to start with %s, naming only the variable', (value) => {
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_SENTRY_DSN: value }))).toThrow(/^Invalid hub environment: HUB_SENTRY_DSN \(invalid\)$/);
  });
});

describe('the industry post pool', () => {
  it('is on by default and turns off with HUB_POOL=off', () => {
    expect(loadRuntimeConfig(runtimeEnv()).POOL).toBe(true);
    expect(loadRuntimeConfig(runtimeEnv({ HUB_POOL: 'off' })).POOL).toBe(false);
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_POOL: 'yes' }))).toThrow(/HUB_POOL \(invalid\)/);
  });
});

describe('Facebook group discovery', () => {
  it('is on by default and turns off with HUB_GROUP_DISCOVERY=off', () => {
    expect(loadRuntimeConfig(runtimeEnv()).GROUP_DISCOVERY).toBe(true);
    expect(loadRuntimeConfig(runtimeEnv({ HUB_GROUP_DISCOVERY: 'off' })).GROUP_DISCOVERY).toBe(false);
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_GROUP_DISCOVERY: 'yes' }))).toThrow(/HUB_GROUP_DISCOVERY \(invalid\)/);
  });
});

describe("the hub's LLM provider", () => {
  it('is unset by default, and workspace providers are off', () => {
    const config = loadRuntimeConfig(runtimeEnv());
    expect(config.HUB_LLM).toBeNull();
    expect(config.WORKSPACE_LLM).toBe(false);
    expect(loadRuntimeConfig(runtimeEnv({ HUB_WORKSPACE_LLM: 'on' })).WORKSPACE_LLM).toBe(true);
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_WORKSPACE_LLM: 'yes' }))).toThrow(/HUB_WORKSPACE_LLM \(invalid\)/);
  });

  it('runs a task without its own model on the classify model, and allows the base URL origin', () => {
    const config = loadRuntimeConfig(
      runtimeEnv({
        HUB_LLM_KIND: 'openai_compatible',
        HUB_LLM_BASE_URL: 'https://llm.example.com/v1',
        HUB_LLM_API_KEY: 'key-not-real',
        HUB_LLM_MODEL_CLASSIFY: 'small',
        HUB_LLM_MODEL_DRAFT: 'large',
      }),
    );
    expect(config.HUB_LLM).toEqual({
      kind: 'openai_compatible',
      baseUrl: 'https://llm.example.com/v1',
      apiKey: 'key-not-real',
      models: { classify: 'small', detect: 'small', score: 'small', draft: 'large', suggest_industry: 'small' },
      legacy: false,
    });
    expect(config.LLM_ALLOWED_HOSTS).toEqual(['https://llm.example.com']);
    expect(config).not.toHaveProperty('HUB_LLM_API_KEY');
  });

  it('names the variables a kind needs, without echoing the key', () => {
    const fails = (env: Env) => {
      try {
        loadRuntimeConfig(runtimeEnv(env));
      } catch (err) {
        expect(String(err)).not.toContain('key-not-real');
        return (err as ConfigError).variables;
      }
      throw new Error('expected a ConfigError');
    };
    expect(fails({ HUB_LLM_KIND: 'ollama' })).toEqual(['HUB_LLM_MODEL_CLASSIFY', 'HUB_LLM_BASE_URL']);
    expect(fails({ HUB_LLM_KIND: 'anthropic', HUB_LLM_MODEL_CLASSIFY: 'm' })).toEqual(['HUB_LLM_API_KEY']);
    expect(fails({ HUB_LLM_KIND: 'anthropic', HUB_LLM_MODEL_CLASSIFY: 'm', HUB_LLM_API_KEY: 'key-not-real', HUB_LLM_BASE_URL: 'https://x.example' })).toEqual([
      'HUB_LLM_BASE_URL',
    ]);
    expect(fails({ HUB_LLM_API_KEY: 'key-not-real', HUB_LLM_MODEL_CLASSIFY: 'm' })).toEqual(['HUB_LLM_API_KEY', 'HUB_LLM_MODEL_CLASSIFY']);
    expect(fails({ HUB_LLM_KIND: 'ollama', HUB_LLM_BASE_URL: 'http://o:11434', HUB_LLM_MODEL_CLASSIFY: 'm', HUB_OLLAMA_URL: 'http://o:11434' })).toEqual([
      'HUB_OLLAMA_URL',
    ]);
  });

  it('still reads the deprecated HUB_OLLAMA_URL as an Ollama provider for every task', () => {
    const config = loadRuntimeConfig(runtimeEnv({ HUB_OLLAMA_URL: 'http://127.0.0.1:11434', HUB_CLASSIFY_MODEL: 'qwen' }));
    expect(config.HUB_LLM).toEqual({
      kind: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      apiKey: null,
      models: { classify: 'qwen', detect: 'qwen', score: 'qwen', draft: 'qwen', suggest_industry: 'qwen' },
      legacy: true,
    });
  });

  it('reads the same HUB_LLM_* alone for `hub eval leads --hub-llm`, without the rest of the hub environment', () => {
    const hubLlm: Env = { HUB_LLM_KIND: 'anthropic', HUB_LLM_API_KEY: 'key-not-real', HUB_LLM_MODEL_CLASSIFY: 'small', HUB_LLM_MODEL_DETECT: 'large' };
    expect(loadHubLlmCliConfig(hubLlm)).toEqual(loadRuntimeConfig(runtimeEnv(hubLlm)).HUB_LLM);
    expect(loadHubLlmCliConfig({})).toBeNull();
    expect(() => loadHubLlmCliConfig({ HUB_LLM_KIND: 'anthropic', HUB_LLM_API_KEY: 'key-not-real' })).toThrow(/^Invalid `hub eval leads --hub-llm` environment: HUB_LLM_MODEL_CLASSIFY \(missing\)$/);
  });
});

describe('Telegram API root', () => {
  it('defaults to Telegram and accepts a self-hosted Bot API server, also in production', () => {
    expect(loadRuntimeConfig(runtimeEnv()).HUB_TELEGRAM_API_ROOT).toBe('https://api.telegram.org');
    expect(loadRuntimeConfig(runtimeEnv({ NODE_ENV: 'production', HUB_TELEGRAM_API_ROOT: 'http://bot-api.lan:8081' })).HUB_TELEGRAM_API_ROOT).toBe(
      'http://bot-api.lan:8081',
    );
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_TELEGRAM_API_ROOT: 'ftp://x' }))).toThrow(/HUB_TELEGRAM_API_ROOT \(invalid\)/);
  });
});

describe('operator Telegram', () => {
  // A fake token of Telegram's shape; not a real credential.
  const token = '123456789:fake-ops-token-for-unit-tests';

  it('is set only with both the bot token and the chat, through the configured API root', () => {
    expect(loadRuntimeConfig(runtimeEnv()).OPS_TELEGRAM).toBeNull();
    expect(loadRuntimeConfig(runtimeEnv({ HUB_OPS_TELEGRAM_BOT_TOKEN: token })).OPS_TELEGRAM).toBeNull();
    expect(loadRuntimeConfig(runtimeEnv({ HUB_OPS_TELEGRAM_CHAT_ID: '-100123' })).OPS_TELEGRAM).toBeNull();
    expect(
      loadRuntimeConfig(runtimeEnv({ HUB_OPS_TELEGRAM_BOT_TOKEN: token, HUB_OPS_TELEGRAM_CHAT_ID: '-100123', HUB_TELEGRAM_API_ROOT: 'http://bot-api.lan:8081/' })).OPS_TELEGRAM,
    ).toEqual({ apiRoot: 'http://bot-api.lan:8081', token, chatId: '-100123' });
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_OPS_TELEGRAM_BOT_TOKEN: 'not-a-token' }))).toThrow(/HUB_OPS_TELEGRAM_BOT_TOKEN \(invalid\)/);
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_OPS_TELEGRAM_CHAT_ID: 'chat 1' }))).toThrow(/HUB_OPS_TELEGRAM_CHAT_ID \(invalid\)/);
  });
});

describe('system back office settings', () => {
  const admin = '0b1c6f3e-6a51-4c55-9a52-3d6e9f0d2a11';
  const other = '7e2a3b4c-1d2e-4f50-8a9b-0c1d2e3f4a5b';

  it('has no admin and no Access check by default', () => {
    const config = loadRuntimeConfig(runtimeEnv());
    expect(config.SYSTEM_ADMINS.size).toBe(0);
    expect(config.ACCESS).toBeNull();
    expect(loadRuntimeConfig(runtimeEnv({ HUB_SYSTEM_ADMINS: '' })).SYSTEM_ADMINS.size).toBe(0);
  });

  it('keeps the listed user ids in lower case and strips the raw variables', () => {
    const config = loadRuntimeConfig(runtimeEnv({ HUB_SYSTEM_ADMINS: ` ${admin.toUpperCase()}, ${other},` }));
    expect([...config.SYSTEM_ADMINS]).toEqual([admin, other]);
    expect(config).not.toHaveProperty('HUB_SYSTEM_ADMINS');
  });

  it('refuses to boot on a value that is not a user id, or on more than 20, naming the variable', () => {
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_SYSTEM_ADMINS: `${admin},admin@example.com` }))).toThrow(/HUB_SYSTEM_ADMINS \(invalid\)/);
    const many = Array.from({ length: 21 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`).join(',');
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_SYSTEM_ADMINS: many }))).toThrow(/HUB_SYSTEM_ADMINS/);
  });

  it('keeps the Access team domain and audience together, and refuses one without the other', () => {
    const config = loadRuntimeConfig(runtimeEnv({ HUB_ACCESS_TEAM_DOMAIN: 'Team.cloudflareaccess.com', HUB_ACCESS_AUD: 'aud-tag' }));
    expect(config.ACCESS).toEqual({ teamDomain: 'team.cloudflareaccess.com', aud: 'aud-tag' });
    expect(config).not.toHaveProperty('HUB_ACCESS_AUD');
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com' }))).toThrow(/HUB_ACCESS_AUD/);
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_ACCESS_AUD: 'aud-tag' }))).toThrow(/HUB_ACCESS_TEAM_DOMAIN/);
    expect(() => loadRuntimeConfig(runtimeEnv({ HUB_ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com', HUB_ACCESS_AUD: 'a' }))).toThrow(
      /HUB_ACCESS_TEAM_DOMAIN \(invalid\)/,
    );
  });
});
