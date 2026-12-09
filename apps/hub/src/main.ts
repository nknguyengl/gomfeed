#!/usr/bin/env node
import type { Server } from 'node:http';
import { z } from 'zod';
import { createHubApp } from './app-module.ts';
import { loadOrExit, loadRuntimeConfig } from './platform/config.ts';
import { flushErrorReports, initErrorReporting } from './platform/error-reporting.ts';
import { createLogger, type Logger } from './platform/logger.ts';

/**
 * The long-running hub process: HTTP on PORT (default 3000), connected as hub_app. It refuses to
 * start with MIGRATION_DATABASE_URL set, with the owner DSN, as a superuser or as a role that
 * owns tables (checked by the platform lifecycle before listening).
 */

const Listen = z.object({
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  HOST: z.string().min(1).default('0.0.0.0'),
});

/** Time allowed for in-flight requests after SIGTERM before their connections are cut. */
const SHUTDOWN_GRACE_MS = 10_000;

export interface RunningHub {
  port: number;
  close(): Promise<void>;
}

export async function startHub(env: NodeJS.ProcessEnv, logger: Logger): Promise<RunningHub> {
  const config = loadOrExit(loadRuntimeConfig, env);
  const listen = Listen.safeParse({ PORT: env.PORT || undefined, HOST: env.HOST || undefined });
  if (!listen.success) throw new Error('Invalid hub environment: PORT or HOST');
  const reporting = initErrorReporting(config.HUB_SENTRY_DSN);

  const app = await createHubApp({ config, logger });
  try {
    await app.listen(listen.data.PORT, listen.data.HOST);
  } catch (err) {
    await app.close().catch(() => undefined);
    throw err;
  }
  const server = app.getHttpServer() as Server;
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : listen.data.PORT;
  logger.info({ port }, 'hub listening');
  logger.info({ errorReporting: reporting ? 'sentry' : 'off' }, 'error reporting');

  let closing: Promise<void> | undefined;
  return {
    port,
    close() {
      // Nest: drain (streams and long-polls end) → server.close → jobs, LISTEN, pools.
      closing ??= (async () => {
        server.closeIdleConnections();
        const timer = setTimeout(() => server.closeAllConnections(), SHUTDOWN_GRACE_MS);
        timer.unref();
        try {
          await app.close();
        } finally {
          clearTimeout(timer);
          await flushErrorReports();
        }
      })();
      return closing;
    },
  };
}

if (import.meta.main) {
  const logger = createLogger({ name: 'hub' });
  try {
    const hub = await startHub(process.env, logger);
    const stop = (signal: string) => {
      logger.info({ signal }, 'shutting down');
      hub.close().then(
        () => process.exit(0),
        (err: unknown) => {
          logger.error({ err }, 'shutdown failed');
          process.exit(1);
        },
      );
    };
    process.once('SIGTERM', () => stop('SIGTERM'));
    process.once('SIGINT', () => stop('SIGINT'));
  } catch (err) {
    logger.error({ err }, 'hub failed to start');
    process.exit(1);
  }
}
