import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { main } from '../../src/cli.ts';
import type { Env } from '../../src/platform/config.ts';
import { createLogger } from '../../src/platform/logger.ts';

function hubEnv(overrides: Env = {}): Env {
  return {
    DATABASE_URL: 'postgres://hub_app:app-pw-not-real@localhost:5432/hub',
    SYSTEM_DATABASE_URL: 'postgres://hub_system:sys-pw-not-real@localhost:5432/hub',
    HUB_KEK: randomBytes(32).toString('base64'),
    BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
    BETTER_AUTH_URL: 'http://localhost:3000',
    HUB_ARTIFACT_DIR: '/tmp/hub-artifacts',
    ...overrides,
  };
}

async function check(env: Env) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(['config', 'check'], {
    env,
    logger: createLogger({ name: 'config-check-test', level: 'fatal' }),
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  const output = [...stdout, ...stderr].join('\n');
  return { code, output, result: JSON.parse(stdout.join('')) as { ok: boolean; issues?: { name: string; message: string }[] } };
}

describe('hub config check', () => {
  it('accepts the environment the hub would start with', async () => {
    const { code, result } = await check(hubEnv({ HUB_YOUTUBE_API_KEY: `AIza${'x'.repeat(35)}` }));
    expect(code).toBe(0);
    expect(result).toEqual({ ok: true });
  });

  it('names a malformed key without printing it', async () => {
    const { code, result, output } = await check(hubEnv({ HUB_YOUTUBE_API_KEY: 'abc-not-a-key' }));
    expect(code).toBe(1);
    expect(result).toEqual({ ok: false, issues: [{ name: 'HUB_YOUTUBE_API_KEY', message: 'invalid' }] });
    expect(output).not.toContain('abc-not-a-key');
  });

  it('names the sender a Resend key needs, and says why', async () => {
    const key = `re_${'k'.repeat(24)}`;
    const { code, result, output } = await check(hubEnv({ HUB_RESEND_API_KEY: key }));
    expect(code).toBe(1);
    expect(result.issues).toEqual([{ name: 'HUB_MAIL_FROM', message: 'required with HUB_RESEND_API_KEY' }]);
    expect(output).not.toContain(key);
  });

  it('reports every wrong variable once, the LLM ones included', async () => {
    const apiKey = 'sk-secret-value-for-test';
    const { code, result, output } = await check(hubEnv({ HUB_LLM_KIND: 'anthropic', HUB_LLM_API_KEY: apiKey, HUB_SYSTEM_ADMINS: 'not-a-uuid' }));
    expect(code).toBe(1);
    expect(result.issues).toEqual(
      expect.arrayContaining([
        { name: 'HUB_LLM_MODEL_CLASSIFY', message: 'required with HUB_LLM_KIND' },
        { name: 'HUB_SYSTEM_ADMINS', message: 'comma-separated user ids (uuid)' },
      ]),
    );
    expect(output).not.toContain(apiKey);
    expect(output).not.toContain('not-a-uuid');
  });

  it('never repeats a value it was given, whichever setting refuses it', async () => {
    // Every variable the desktop app sets, each with a wrong value it can be found by.
    const names = [
      'HUB_YOUTUBE_API_KEY',
      'HUB_RESEND_API_KEY',
      'HUB_MAIL_FROM',
      'HUB_LLM_KIND',
      'HUB_LLM_BASE_URL',
      'HUB_LLM_API_KEY',
      'HUB_LLM_MODEL_CLASSIFY',
      'HUB_LLM_MODEL_DETECT',
      'HUB_LLM_MODEL_SCORE',
      'HUB_LLM_MODEL_DRAFT',
      'HUB_LLM_MODEL_SUGGEST_INDUSTRY',
      'HUB_FIRECRAWL_API_KEY',
      'HUB_SERPER_API_KEY',
      'HUB_SYSTEM_ADMINS',
    ];
    const given = Object.fromEntries(names.map((name, i) => [name, `wrong value ${i} marker${i}x`]));
    const { code, result, output } = await check(hubEnv(given));
    expect(code).toBe(1);
    expect(result.issues?.length).toBeGreaterThan(0);
    for (const value of Object.values(given)) expect(output).not.toContain(value);
    expect(output).not.toMatch(/marker\d+x/);
  });

  it('refuses what the hub refuses at start', async () => {
    const { code, result, output } = await check(hubEnv({ MIGRATION_DATABASE_URL: 'postgres://hub_owner:owner-pw@localhost/hub' }));
    expect(code).toBe(1);
    expect(result.issues).toEqual([{ name: 'MIGRATION_DATABASE_URL', message: 'invalid' }]);
    expect(output).not.toContain('owner-pw');
  });
});
