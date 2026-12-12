import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Put, Req, Res } from '@nestjs/common';
import {
  AgentHello,
  AgentIdentityResponse,
  CliExchangeRequest,
  EnrollRequest,
  JobResult,
  LeaseRequest,
  PresignRequest,
  LeaveResponse,
  RotateResponse,
  SetProfilesRequest,
  SetProfilesResponse,
  WhoamiResponse,
  type CliExchangeResponse,
  type EnrollResponse,
  type LeaseResponse,
  type PollResponse,
  type PresignResponse,
} from '@gomfeed/contracts';
import type { Request, Response } from 'express';
import { clientIp } from '../../../../platform/nest/client-ip.ts';
import { AgentOnly, AgentScoped, Public } from '../../../../platform/nest/scope-decorators.ts';
import type { RuntimeConfig } from '../../../../platform/config.ts';
import { HUB_CONFIG, type HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { AgentAccess } from '../../app/agent-access.ts';
import { AgentArtifacts } from '../../app/agent-artifacts.ts';
import { AgentJobsService } from '../../app/agent-jobs.ts';
import { AgentPoll, type AgentPrincipal } from '../../app/agent-poll.ts';
import { AgentRegistry } from '../../app/agent-registry.ts';
import { optionalUuid, parseUuid } from './params.ts';

type AgentRequest = Request & HubRequestFields;

/** Set by `AgentAuthGuard` from the bearer; never from the path, a header or a cookie. */
function principalOf(req: AgentRequest): AgentPrincipal {
  const tenant = req.tenant;
  if (tenant?.source !== 'agent' || !tenant.agentId) throw new Error('agent route reached without an agent principal');
  return { workspaceId: tenant.workspaceId, agentId: tenant.agentId };
}

/**
 * `/agent/v1/*`, called by agents only. Authentication is the bearer `agentId:secret`; a session
 * cookie is ignored. Every answer is 200 (or 204 for an upload) so the agent reads one shape.
 * Scopes are set per route: enrollment is public, the long-poll holds no transaction.
 */
@Controller('agent/v1')
export class AgentController {
  constructor(
    private readonly access: AgentAccess,
    private readonly poller: AgentPoll,
    private readonly jobs: AgentJobsService,
    private readonly registry: AgentRegistry,
    private readonly artifacts: AgentArtifacts,
    @Inject(HUB_CONFIG) private readonly config: Pick<RuntimeConfig, 'HUB_MIN_AGENT_VERSION'>,
  ) {}

  /** Credential check for `gomfeed doctor`: authenticates and answers, nothing else (no lease, no presence). */
  @Get('whoami')
  @AgentOnly()
  whoami(@Req() req: AgentRequest): WhoamiResponse {
    const { agentId, workspaceId } = principalOf(req);
    return WhoamiResponse.parse({ agentId, workspaceId, minVersion: this.config.HUB_MIN_AGENT_VERSION });
  }

  /** The workspace and owner of the agent by name, for the desktop app. Like whoami: no lease, no presence. */
  @Get('identity')
  @AgentScoped()
  identity(@Req() req: AgentRequest): Promise<AgentIdentityResponse> {
    return this.registry.identity(principalOf(req).agentId);
  }

  /** The agent's whole list of Chrome profiles; the agent keeps its id and the other profiles' accounts. */
  @Put('profiles')
  @AgentScoped()
  @HttpCode(200)
  async setProfiles(@Req() req: AgentRequest, @Body({ schema: SetProfilesRequest }) body: SetProfilesRequest): Promise<SetProfilesResponse> {
    return SetProfilesResponse.parse({ profiles: await this.registry.setProfiles(principalOf(req).agentId, body.profiles) });
  }

  /** The agent revokes itself (sign out, switch of workspace); its credential stops working at once. */
  @Post('leave')
  @AgentScoped()
  @HttpCode(200)
  async leave(@Req() req: AgentRequest): Promise<LeaveResponse> {
    await this.registry.leave(principalOf(req).agentId);
    return LeaveResponse.parse({ revoked: true });
  }

  /** The answer carries the device secret: never stored by a cache. */
  @Post('enroll')
  @Public()
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  enroll(@Req() req: Request, @Body({ schema: EnrollRequest }) body: EnrollRequest): Promise<EnrollResponse> {
    return this.access.enroll(body, clientIp(req));
  }

  /** `gomfeed login` through the browser: code + PKCE verifier for an enrollment token (never cached). */
  @Post('cli-exchange')
  @Public()
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  cliExchange(@Req() req: Request, @Body({ schema: CliExchangeRequest }) body: CliExchangeRequest): Promise<CliExchangeResponse> {
    return this.access.exchangeCliCode(body, clientIp(req));
  }

  /**
   * The wait ends when the client goes away. `res` 'close' before the response finished means the
   * connection dropped (the request's own 'close' fires once its body was read, so it cannot tell).
   */
  @Post('poll')
  @AgentOnly()
  @HttpCode(200)
  async poll(
    @Req() req: AgentRequest,
    @Res({ passthrough: true }) res: Response,
    @Body({ schema: AgentHello }) hello: AgentHello,
  ): Promise<PollResponse> {
    const gone = new AbortController();
    const onClose = () => {
      if (!res.writableFinished) gone.abort();
    };
    res.on('close', onClose);
    if (req.socket.destroyed) gone.abort();
    try {
      return await this.poller.poll(principalOf(req), hello, gone.signal);
    } finally {
      res.off('close', onClose);
    }
  }

  @Post('jobs/:id/start')
  @AgentScoped()
  @HttpCode(200)
  async start(@Req() req: AgentRequest, @Param('id') id: string, @Body({ schema: LeaseRequest }) body: LeaseRequest): Promise<LeaseResponse> {
    const { agentId } = principalOf(req);
    const lease = await this.jobs.start(agentId, parseUuid(id), body.leaseToken);
    await this.registry.touch(agentId);
    return lease;
  }

  @Post('jobs/:id/heartbeat')
  @AgentScoped()
  @HttpCode(200)
  async heartbeat(
    @Req() req: AgentRequest,
    @Param('id') id: string,
    @Body({ schema: LeaseRequest }) body: LeaseRequest,
  ): Promise<LeaseResponse> {
    const { agentId } = principalOf(req);
    const lease = await this.jobs.heartbeat(agentId, parseUuid(id), body.leaseToken);
    await this.registry.touch(agentId);
    return lease;
  }

  /** 200 also for a resend of a result already recorded under the same lease token. */
  @Post('jobs/:id/result')
  @AgentScoped()
  @HttpCode(200)
  async result(@Req() req: AgentRequest, @Param('id') id: string, @Body({ schema: JobResult }) body: JobResult): Promise<object> {
    await this.jobs.finish(principalOf(req).agentId, parseUuid(id), body);
    return {};
  }

  @Post('rotate')
  @AgentScoped()
  @HttpCode(200)
  async rotate(@Req() req: AgentRequest): Promise<RotateResponse> {
    return RotateResponse.parse({ deviceSecret: await this.registry.rotateSecret(principalOf(req).agentId) });
  }

  @Post('artifacts/presign')
  @AgentScoped()
  @HttpCode(200)
  presign(@Req() req: AgentRequest, @Body({ schema: PresignRequest }) body: PresignRequest): Promise<PresignResponse> {
    return this.artifacts.presign(principalOf(req).agentId, body);
  }

  /**
   * Disk store only; the raw body parser for this path accepts the artifact types up to the size
   * cap. No request transaction: the upload runs its own, so it can remove the file if that fails.
   */
  @Put('artifacts/:id')
  @AgentOnly()
  @HttpCode(204)
  async upload(@Req() req: AgentRequest, @Param('id') id: string): Promise<void> {
    const token = req.headers['x-lease-token'];
    const { agentId, workspaceId } = principalOf(req);
    await this.artifacts.upload({
      workspaceId,
      agentId,
      artifactId: parseUuid(id),
      leaseToken: optionalUuid(token),
      contentType: req.headers['content-type'],
      body: req.body,
    });
  }
}
