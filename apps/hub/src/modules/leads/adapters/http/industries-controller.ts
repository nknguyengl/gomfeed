import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { CreateIndustryRequest, SuggestIndustryRequest, type IndustrySuggestion, type LeadSettings } from '@gomfeed/contracts';
import type { Request, Response } from 'express';
import type { Logger } from '../../../../platform/logger.ts';
import { HubHttpError, mapError } from '../../../../platform/nest/error-filter.ts';
import { SignedIn, TenantOnly, TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import { LOGGER, type HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { IndustrySuggester } from '../../app/industry-suggester.ts';
import { type SuggestOwner, type SuggestRun, SuggestRuns } from '../../app/suggest-runs.ts';

type TenantRequest = Request & HubRequestFields;

/** A comment line this often keeps proxies (Cloudflare cuts a silent response after 100 s) from closing the stream. */
export const KEEP_ALIVE_MS = 15_000;

function member(req: TenantRequest): { workspaceId: string; userId: string } {
  const tenant = req.tenant;
  if (!tenant?.userId) throw new Error('tenant route reached without a signed-in member');
  return { workspaceId: tenant.workspaceId, userId: tenant.userId };
}

function signedInUser(req: TenantRequest): string {
  const userId = req.session?.userId;
  if (!userId) throw new Error('signed-in route reached without a session');
  return userId;
}

/**
 * Starts `owner`'s suggestion as server-sent events and follows it, or refuses with a plain JSON
 * 429 while one of the user's is still going.
 */
function startSuggestStream(
  deps: { suggester: IndustrySuggester; runs: SuggestRuns; logger: Logger },
  owner: SuggestOwner,
  userId: string,
  body: SuggestIndustryRequest,
  res: Response,
): void {
  const run = deps.runs.start(owner, userId, async (report) => {
    try {
      return { type: 'done', suggestion: await deps.suggester.suggest(owner, body, new Date(), report) };
    } catch (err) {
      const { status, code, message } = mapError(err);
      // As the error filter does: a 5xx other than "busy" may carry internals, so only the log has them.
      if (status >= 500 && status !== 503) deps.logger.error({ err }, 'request failed');
      return { type: 'error', status, code, message: message.slice(0, 500) };
    }
  });
  if (!run) throw new HubHttpError(429, 'RATE_LIMITED', 'A suggestion is already running; wait for it to finish');
  streamRun(run, res, deps.logger);
}

/** The user's running suggestion of `owner`, or the one that ended in the last minutes; 404 when there is none. */
function resumeSuggestStream(runs: SuggestRuns, owner: SuggestOwner, userId: string, res: Response, logger: Logger): void {
  const run = runs.find(owner, userId);
  if (!run) throw new HubHttpError(404, 'NOT_FOUND', 'No suggestion is running or recently ended');
  streamRun(run, res, logger);
}

function streamRun(run: SuggestRun, res: Response, logger: Logger): void {
  res.status(200);
  res.setHeader('content-type', 'text/event-stream; charset=utf-8');
  res.setHeader('cache-control', 'private, no-store, no-transform');
  res.setHeader('x-accel-buffering', 'no');
  res.flushHeaders();
  let open = true;
  const keepAlive = setInterval(() => {
    if (open) res.write(': keep-alive\n\n');
  }, KEEP_ALIVE_MS);
  let stop: (() => void) | undefined;
  const close = () => {
    if (!open) return;
    open = false;
    clearInterval(keepAlive);
    stop?.();
  };
  stop = run.follow((event) => {
    if (!open) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
    if (event.type === 'done' || event.type === 'error') {
      res.end();
      close();
    }
  });
  if (!open) stop();
  res.on('close', () => {
    if (open && !run.ended) logger.warn({ events: run.events.length }, 'suggestion stream closed before its end');
    close();
  });
}

/** `/api/w/:ws/industries`: suggest the workspace's industry, or add a new one to the catalog. */
@Controller('api/w/:ws/industries')
export class IndustriesController {
  constructor(
    readonly suggester: IndustrySuggester,
    readonly runs: SuggestRuns,
    @Inject(LOGGER) readonly logger: Logger,
  ) {}

  /** No request transaction: the model call takes seconds. */
  @Post('suggest')
  @HttpCode(200)
  @TenantOnly()
  @Can('lead:configure')
  suggest(@Req() req: TenantRequest, @Body({ schema: SuggestIndustryRequest }) body: SuggestIndustryRequest): Promise<IndustrySuggestion> {
    return this.suggester.suggest({ workspaceId: member(req).workspaceId }, body);
  }

  /**
   * The same suggestion as server-sent events (`SuggestEvent`): the steps as they happen and the
   * business card as the model writes it, then `done` or `error`. A refusal before the stream
   * starts (sign-in, role, body, a run of the member's still going) is a plain JSON error. The
   * suggestion runs to its end even when the member leaves, so it is counted like any other, and
   * `GET` reads it again.
   */
  @Post('suggest/stream')
  @TenantOnly()
  @Can('lead:configure')
  suggestStream(@Req() req: TenantRequest, @Body({ schema: SuggestIndustryRequest }) body: SuggestIndustryRequest, @Res() res: Response): void {
    const { workspaceId, userId } = member(req);
    startSuggestStream(this, { workspaceId }, userId, body, res);
  }

  /**
   * The member's running suggestion, or the one that ended in the last minutes, from its first
   * event: how a browser whose connection dropped reads the rest. 404 when there is none.
   */
  @Get('suggest/stream')
  @TenantOnly()
  @Can('lead:configure')
  resumeStream(@Req() req: TenantRequest, @Res() res: Response): void {
    const { workspaceId, userId } = member(req);
    resumeSuggestStream(this.runs, { workspaceId }, userId, res, this.logger);
  }

  @Post()
  @TenantScoped()
  @Can('lead:configure')
  create(@Req() req: TenantRequest, @Body({ schema: CreateIndustryRequest }) body: CreateIndustryRequest): Promise<LeadSettings> {
    return this.suggester.create(member(req).userId, body.profile);
  }
}

/**
 * `/api/me/industries/suggest/stream`: the same streamed suggestion for a signed-in user who has
 * no workspace yet, the first-run wizard's, whose workspace is created only when they save. The
 * hub's model pays, under a daily limit per user and one for the hub; the industry saved in the
 * new workspace next reads what this suggestion drafted.
 */
@Controller('api/me/industries')
@SignedIn()
export class MyIndustriesController {
  constructor(
    readonly suggester: IndustrySuggester,
    readonly runs: SuggestRuns,
    @Inject(LOGGER) readonly logger: Logger,
  ) {}

  @Post('suggest/stream')
  suggestStream(@Req() req: TenantRequest, @Body({ schema: SuggestIndustryRequest }) body: SuggestIndustryRequest, @Res() res: Response): void {
    const userId = signedInUser(req);
    startSuggestStream(this, { userId }, userId, body, res);
  }

  @Get('suggest/stream')
  resumeStream(@Req() req: TenantRequest, @Res() res: Response): void {
    const userId = signedInUser(req);
    resumeSuggestStream(this.runs, { userId }, userId, res, this.logger);
  }

  /** 204 while the hub still holds this drafted profile for the user's next workspace, else 409. */
  @Post('drafted')
  @HttpCode(204)
  checkDrafted(@Req() req: TenantRequest, @Body({ schema: CreateIndustryRequest }) body: CreateIndustryRequest): void {
    this.suggester.checkUserDraft(signedInUser(req), body.profile);
  }
}
