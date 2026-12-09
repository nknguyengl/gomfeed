#!/usr/bin/env node
/**
 * A throwaway hub for browser tests: Postgres 18 in a test container, roles and migrations
 * applied, then the SWC build of the hub on E2E_PORT (default 3100) serving the SPA from
 * HUB_WEB_DIR. Prints `e2e hub ready <url>` once it listens. SIGTERM/SIGINT stop the hub and the
 * container; SIGUSR2 restarts only the hub. The hub's Telegram bots talk to a fake Bot API on
 * E2E_TELEGRAM_PORT (default 3112), its Discord bots to a fake Discord API and gateway on
 * E2E_DISCORD_PORT (default 3113), its Zalo bots to a fake Zalo Bot API on E2E_ZALO_PORT (default
 * 3114). Needs Docker and a prior `pnpm --filter hub build`.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { runMigrations } from '../src/platform/db/migrate.ts';
import { createLogger } from '../src/platform/logger.ts';
import { bootstrapRoles, containerBackup, TEST_PASSWORDS, withCredentials } from '../test/db/helpers.ts';
import { startFakeDiscord } from '../test/fake-discord-api.ts';
import { startFakeTelegram } from '../test/fake-telegram-api.ts';
import { startFakeZalo } from '../test/fake-zalo-api.ts';

const port = Number(process.env.E2E_PORT ?? 3100);
const origin = process.env.E2E_ORIGIN ?? `http://localhost:${port}`;
// API only by default: the Next.js app in apps/web serves the pages and forwards /api here.
const webDir = process.env.HUB_WEB_DIR;

// The Bot API the hub's Telegram bots talk to: a fake on 127.0.0.1, driven through its `/__control/*` routes.
const telegram = await startFakeTelegram({ port: Number(process.env.E2E_TELEGRAM_PORT ?? 3112) });
// Discord's REST API and gateway, faked the same way.
const discord = await startFakeDiscord({ port: Number(process.env.E2E_DISCORD_PORT ?? 3113) });
// The Zalo Bot API, faked the same way.
const zalo = await startFakeZalo({ port: Number(process.env.E2E_ZALO_PORT ?? 3114) });
const container = await new PostgreSqlContainer('postgres:18').start();
const stopContainer = () =>
  Promise.all([container.stop().catch(() => undefined), telegram.close().catch(() => undefined), discord.close().catch(() => undefined), zalo.close().catch(() => undefined)]);
try {
  const superUrl = container.getConnectionUri();
  await bootstrapRoles(superUrl);
  const backupDir = await mkdtemp(path.join(tmpdir(), 'hub-e2e-backups-'));
  await runMigrations({
    connectionString: withCredentials(superUrl, 'hub_owner', TEST_PASSWORDS.hub_owner),
    backupDir,
    backup: containerBackup(container.getId()),
  });

  const built = path.resolve(import.meta.dirname, '../dist/main.js');
  const { startHub } = (await import(built)) as typeof import('../src/main.ts');
  const logger = createLogger({ name: 'e2e-hub', level: (process.env.LOG_LEVEL as 'info' | undefined) ?? 'warn' });
  // The same settings (so the same KEK and auth secret) on every start: sessions survive a restart.
  const hubEnv = {
    PATH: process.env.PATH,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATABASE_URL: withCredentials(superUrl, 'hub_app', TEST_PASSWORDS.hub_app),
    SYSTEM_DATABASE_URL: withCredentials(superUrl, 'hub_system', TEST_PASSWORDS.hub_system),
    HUB_KEK: randomBytes(32).toString('base64'),
    BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
    BETTER_AUTH_URL: origin,
    // More origins the browser may use for the same app (localhost and 127.0.0.1), comma-separated.
    ...(process.env.E2E_TRUSTED_ORIGINS ? { HUB_TRUSTED_ORIGINS: process.env.E2E_TRUSTED_ORIGINS } : {}),
    HUB_ARTIFACT_DIR: await mkdtemp(path.join(tmpdir(), 'hub-e2e-artifacts-')),
    ...(webDir ? { HUB_WEB_DIR: webDir } : {}),
    // The hub's model of every task: a real Ollama and model when E2E_OLLAMA_URL and E2E_CLASSIFY_MODEL point
    // at one, otherwise whatever fake answers on E2E_OLLAMA_PORT.
    HUB_LLM_KIND: 'ollama',
    HUB_LLM_BASE_URL: process.env.E2E_OLLAMA_URL ?? `http://127.0.0.1:${process.env.E2E_OLLAMA_PORT ?? 3111}`,
    HUB_LLM_MODEL_CLASSIFY: process.env.E2E_CLASSIFY_MODEL ?? 'e2e-model',
    HUB_TELEGRAM_API_ROOT: telegram.url,
    HUB_DISCORD_API_ROOT: `${discord.url}/api`,
    HUB_ZALO_API_ROOT: zalo.url,
    // Reply checks 1 and 4 minutes after posting, so a spec sees two checks. The second offset is
    // past the first by more than one tick (a minute): a late first check never covers both.
    HUB_REPLY_CHECK_OFFSETS: process.env.E2E_REPLY_CHECK_OFFSETS ?? '60,240,86400,259200',
  };
  let hub = await startHub(hubEnv, logger);
  console.log(`e2e hub ready ${origin}`);

  let stopping = false;
  /** Serializes restarts and shutdown so the hub is never closed twice. */
  let busy: Promise<void> = Promise.resolve();

  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await busy.catch(() => undefined);
      await hub.close();
    } finally {
      await stopContainer();
      process.exit(0);
    }
  };

  // SIGUSR2 restarts only the hub (graceful close, then a fresh start on the same database), so
  // browser tests can watch clients reconnect. Prints the ready line again once it listens.
  const restart = () => {
    busy = busy.then(async () => {
      if (stopping) return;
      await hub.close();
      hub = await startHub(hubEnv, logger);
      console.log(`e2e hub ready ${origin}`);
    });
    busy.catch((err: unknown) => {
      console.error(err);
      void stop();
    });
  };

  process.once('SIGTERM', () => void stop());
  process.once('SIGINT', () => void stop());
  process.on('SIGUSR2', restart);
} catch (err) {
  console.error(err);
  await stopContainer();
  process.exit(1);
}
