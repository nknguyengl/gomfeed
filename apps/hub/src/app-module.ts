import path from 'node:path';
import { Module, StandardSchemaValidationPipe, type DynamicModule } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { toNodeHandler } from 'better-auth/node';
import express, { type NextFunction, type Request, type Response } from 'express';
import { AGENT_PROTOCOL_PATH, ARTIFACT_CONTENT_TYPES, ARTIFACT_MAX_BYTES } from '@gomfeed/contracts';
import { AccountsModule } from './modules/accounts/index.ts';
import { AgentsModule } from './modules/agents/index.ts';
import { ApprovalModule, type DiscordOptions, type TelegramOptions, type ZaloOptions } from './modules/approval/index.ts';
import { ClassifyModule } from './modules/classify/index.ts';
import { CollectModule, type CollectOptions } from './modules/collect/index.ts';
import { DiscoveryModule, type DiscoveryOptions } from './modules/discovery/index.ts';
import { authFetchHandler, IdentityModule, type IdentityAuth } from './modules/identity/index.ts';
import { LeadsModule, SiteReadingModule, type SiteReadingOptions } from './modules/leads/index.ts';
import { LlmModule, type LlmOptions } from './modules/llm/index.ts';
import { McpModule } from './modules/mcp/index.ts';
import type { OutreachOptions } from './modules/outreach/index.ts';
import { TrackingModule } from './modules/tracking/index.ts';
import type { RuntimeConfig } from './platform/config.ts';
import { reportError } from './platform/error-reporting.ts';
import type { AnyJobDefinition } from './platform/jobs.ts';
import type { Logger } from './platform/logger.ts';
import type { Mailer } from './platform/mail/mailer.ts';
import { applyTrustProxy, forwardClientIp } from './platform/nest/client-ip.ts';
import { csrfGuard } from './platform/nest/csrf.ts';
import { codeForStatus, errorBody } from './platform/nest/error-filter.ts';
import { NotifyHub } from './platform/nest/notify-hub.ts';
import { PlatformModule } from './platform/nest/platform-module.ts';
import { requestLogger } from './platform/nest/request-logger.ts';
import { isAuthPath, sessionActor } from './platform/nest/session-actor.ts';
import { AUTH, SESSION_RESOLVER, type SessionResolver } from './platform/nest/tokens.ts';

/** Job definitions of every module; later phases append theirs. */
const JOB_DEFINITIONS: readonly AnyJobDefinition[] = [];

/** Paths owned by the API and the asset server; everything else GET is the SPA. */
const NOT_SPA = ['/api/', '/agent/', '/assets/'];
const isSpaPath = (p: string) => p !== '/healthz' && p !== '/api' && p !== '/agent' && !NOT_SPA.some((prefix) => p.startsWith(prefix));

export interface HubAppOptions {
  config: RuntimeConfig;
  logger: Logger;
  /** Feature modules beside identity; they consume the platform's global providers. */
  modules?: readonly DynamicModule[];
  /** Test seams of the collector: a fake RSSHub reader. */
  collect?: CollectOptions;
  /** Discovery seams (fake search engines, no wait between requests). */
  discovery?: DiscoveryOptions;
  /** Test seams of the LLM tasks: a fake hub default model (null: none), a fake provider network. */
  llm?: LlmOptions;
  /** Test seams of industry suggestions from a link: a fake page reader, null for none. */
  siteReading?: SiteReadingOptions;
  /** Test seams of outreach: the clock write budgets are planned on. */
  outreach?: OutreachOptions;
  /** Test seams of the Telegram bots: their leader lock and sweep, `false` for no bot at all. */
  telegram?: TelegramOptions | false;
  /** Test seams of the Discord bots: their leader lock and sweep, `false` for no bot at all. */
  discord?: DiscordOptions | false;
  /** Test seams of the Zalo bots: their leader lock, poll and sweep, `false` for no bot at all. */
  zalo?: ZaloOptions | false;
  /** Test seam: a fake transport in place of Resend, used only when the config turns mail on. */
  mailer?: Mailer;
}

@Module({})
export class AppModule {
  static forRoot(options: HubAppOptions): DynamicModule {
    const collect = CollectModule.register(options.collect);
    const approval = ApprovalModule.register(options.outreach, options.telegram, options.discord, options.zalo);
    return {
      module: AppModule,
      imports: [
        PlatformModule.forRoot({
          config: options.config,
          logger: options.logger,
          jobs: JOB_DEFINITIONS,
          mailer: options.mailer,
          // Agents provides AGENT_AUTHENTICATOR to the platform's AgentAuthGuard.
          providers: [IdentityModule.register(), AgentsModule.register()],
        }),
        AccountsModule.register(),
        collect,
        LlmModule.register(options.llm),
        SiteReadingModule.register(options.siteReading),
        ClassifyModule.register(),
        LeadsModule.register(),
        DiscoveryModule.register(collect, options.discovery),
        approval,
        McpModule.register(collect, approval),
        TrackingModule.register(),
        ...(options.modules ?? []),
      ],
    };
  }
}

/**
 * A built single-page app (`HUB_WEB_DIR`) on the same origin: hashed `/assets/*` are immutable and a
 * missing one is a plain 404 (never index.html, or a stale tab would parse HTML as JS); other
 * root files are served as is; every other GET falls back to `index.html`, never cached.
 */
function serveSpa(app: NestExpressApplication, webDir: string): void {
  const noCache = (res: Response) => res.setHeader('cache-control', 'no-cache');
  app.use(
    '/assets',
    express.static(path.join(webDir, 'assets'), { fallthrough: false, immutable: true, maxAge: '1y', index: false }),
    (err: { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
      res.status(err.status ?? 404).end();
    },
  );
  const rootFiles = express.static(webDir, { index: false, setHeaders: noCache });
  const index = path.join(webDir, 'index.html');
  app.use((req: Request, res: Response, next: NextFunction) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !isSpaPath(req.path)) return next();
    rootFiles(req, res, () => {
      noCache(res);
      res.sendFile(index, (err) => {
        if (err) next(err);
      });
    });
  });
}

/**
 * Composition root. Raw Express middleware runs before Nest routing, in this order:
 * request id + context → refuse while draining → CSRF → auth actor → better-auth (needs the
 * unparsed body) → agent body parsers → JSON parser → static SPA → Nest routes (scope guard, filters, pipes).
 */
export async function createHubApp(options: HubAppOptions): Promise<NestExpressApplication> {
  const { config, logger } = options;
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(options), {
    bodyParser: false,
    logger: false,
    abortOnError: false,
  });
  app.disable('x-powered-by');
  // Behind Caddy, the client address rate limits use comes from X-Forwarded-For of trusted peers only.
  applyTrustProxy(app, config.HUB_TRUST_PROXY);
  // On every response: the SPA's pages must not be framed (clickjacking), browsers must not
  // sniff content types, and invitation URLs must not leak through Referer to other sites.
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('content-security-policy', "frame-ancestors 'none'");
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'same-origin');
    next();
  });
  const hub = app.get(NotifyHub);
  const auth = app.get<IdentityAuth>(AUTH);
  const resolveSession = app.get<SessionResolver>(SESSION_RESOLVER);
  const authHandler = toNodeHandler(authFetchHandler(auth));

  app.use(requestLogger(logger));
  app.use((_req: Request, res: Response, next: NextFunction) => {
    if (!hub.isDraining) return next();
    res.setHeader('retry-after', '1');
    res.setHeader('connection', 'close');
    res.status(503).json(errorBody('BUSY', 'Shutting down'));
  });
  app.use(csrfGuard(config.HUB_TRUSTED_ORIGINS));
  app.use(sessionActor(resolveSession, logger));
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!isAuthPath(req.path)) return next();
    forwardClientIp(req);
    authHandler(req, res).catch((err: unknown) => {
      logger.error({ err }, 'auth handler failed');
      reportError(err);
      if (!res.headersSent) res.status(500).json(errorBody('INTERNAL', 'Internal error'));
    });
  });
  // Agent bodies first: artifact uploads (disk store) are raw bytes of the allowed types up to the
  // artifact cap; the unauthenticated enrollment gets a few kB; job results may carry up to 100
  // feed rows. Everything else keeps the 100 kB cap. A body parsed once is not parsed again.
  const artifactBody = express.raw({ type: [...ARTIFACT_CONTENT_TYPES], limit: ARTIFACT_MAX_BYTES });
  app.use(`${AGENT_PROTOCOL_PATH}/artifacts`, (req: Request, res: Response, next: NextFunction) =>
    req.method === 'PUT' ? artifactBody(req, res, next) : next(),
  );
  app.use(`${AGENT_PROTOCOL_PATH}/enroll`, express.json({ limit: '16kb' }));
  app.use(AGENT_PROTOCOL_PATH, express.json({ limit: '2mb' }));
  app.use(express.json({ limit: '100kb' }));
  if (config.HUB_WEB_DIR) serveSpa(app, config.HUB_WEB_DIR);
  // Errors of the raw middleware above (malformed or oversized JSON, a failed sendFile); Nest
  // routes have their own filter.
  app.use((err: { status?: number; type?: string }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const status = typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) {
      logger.error({ err }, 'request failed before routing');
      reportError(err);
    }
    res.status(status).json(errorBody(codeForStatus(status), status === 500 ? 'Internal error' : 'Invalid request body'));
  });

  app.useGlobalPipes(new StandardSchemaValidationPipe());
  return app;
}
