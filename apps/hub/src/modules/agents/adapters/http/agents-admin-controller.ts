import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import {
  AgentJobQuery,
  AgentQuery,
  CreateCliAuthorizationInput,
  CreateEnrollmentInput,
  type AgentJobList,
  type AgentList,
  type AgentPage,
  type CliAuthorizationCreated,
  type EnrollmentCreated,
} from '@gomfeed/contracts';
import type { Request, Response } from 'express';
import { HubHttpError } from '../../../../platform/nest/error-filter.ts';
import { TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import { PERMISSION_CHECKER, type HubRequestFields, type PermissionChecker } from '../../../../platform/nest/tokens.ts';
import { AgentArtifacts } from '../../app/agent-artifacts.ts';
import { AgentJobsService } from '../../app/agent-jobs.ts';
import { AgentRegistry } from '../../app/agent-registry.ts';
import { parseUuid } from './params.ts';

type TenantRequest = Request & HubRequestFields;

const userOf = (req: TenantRequest): string => {
  const userId = req.tenant?.userId;
  if (!userId) throw new Error('tenant route reached without a signed-in member');
  return userId;
};

const notFound = () => new HubHttpError(404, 'NOT_FOUND', 'No such agent in this workspace');

/** `/api/w/:ws/agents*`: enrollment, the agent list, revocation, deletion and rotation requests. */
@Controller('api/w/:ws/agents')
@TenantScoped()
export class AgentsAdminController {
  constructor(private readonly registry: AgentRegistry) {}

  /** The token is in this response only (never cached); the hub keeps its hash. */
  @Post('enrollments')
  @Can('agent:manage')
  @Header('cache-control', 'no-store')
  enroll(@Req() req: TenantRequest, @Body({ schema: CreateEnrollmentInput }) body: CreateEnrollmentInput): Promise<EnrollmentCreated> {
    return this.registry.createEnrollment(userOf(req), body.ownerUserId);
  }

  /** `gomfeed login` in the browser: the member approves this machine; the code is in this response only. */
  @Post('cli-authorizations')
  @Can('agent:manage')
  @Header('cache-control', 'no-store')
  authorizeCli(@Req() req: TenantRequest, @Body({ schema: CreateCliAuthorizationInput }) body: CreateCliAuthorizationInput): Promise<CliAuthorizationCreated> {
    return this.registry.createCliAuthorization(userOf(req), body);
  }

  @Get()
  @Can('workspace:read')
  list(@Query({ schema: AgentQuery }) query: AgentQuery): Promise<AgentList | AgentPage> {
    return this.registry.list(query);
  }

  @Post(':id/revoke')
  @Can('agent:manage')
  @HttpCode(204)
  async revoke(@Req() req: TenantRequest, @Param('id') id: string): Promise<void> {
    if (!(await this.registry.revoke(parseUuid(id), { type: 'user', id: userOf(req) }, 'admin'))) throw notFound();
  }

  /** Only a revoked agent can be deleted: a live one is revoked first, so its machine stops at once. */
  @Delete(':id')
  @Can('agent:manage')
  @HttpCode(204)
  async delete(@Req() req: TenantRequest, @Param('id') id: string): Promise<void> {
    const outcome = await this.registry.delete(parseUuid(id), userOf(req));
    if (outcome === 'not_found') throw notFound();
    if (outcome === 'live') throw new HubHttpError(409, 'CONFLICT', 'Revoke the agent before deleting it');
    if (outcome === 'busy') throw new HubHttpError(409, 'CONFLICT', 'A comment of this agent is still unresolved: resolve it in Outreach first');
  }

  /** Ends the rest of a machine whose accounts were asked to verify themselves. */
  @Post(':id/end-rest')
  @Can('agent:manage')
  @HttpCode(204)
  async endRest(@Req() req: TenantRequest, @Param('id') id: string): Promise<void> {
    if (!(await this.registry.endRest(parseUuid(id), userOf(req)))) throw new HubHttpError(409, 'CONFLICT', 'This agent is not resting');
  }

  @Post(':id/rotate')
  @Can('agent:manage')
  @HttpCode(204)
  async rotate(@Req() req: TenantRequest, @Param('id') id: string): Promise<void> {
    if (!(await this.registry.requestRotation(parseUuid(id), userOf(req)))) throw notFound();
  }
}

/**
 * `GET /api/w/:ws/agent-jobs`: the job queue of the workspace, newest first. A failed job's message
 * can quote a page, an account or a path on the agent's machine, so only members who act on jobs
 * (`draft:edit`: operators and up) read it; viewers get the error code alone.
 */
@Controller('api/w/:ws/agent-jobs')
@TenantScoped()
export class AgentJobsController {
  constructor(
    private readonly jobs: AgentJobsService,
    @Inject(PERMISSION_CHECKER) private readonly can: PermissionChecker,
  ) {}

  @Get()
  @Can('workspace:read')
  list(@Req() req: TenantRequest, @Query({ schema: AgentJobQuery }) query: AgentJobQuery): Promise<AgentJobList> {
    return this.jobs.list(query, { errorMessages: this.can(req.tenant?.role ?? '', 'draft:edit') });
  }
}

/**
 * `GET /api/w/:ws/artifacts/:id` for the SPA: the bytes (disk store) or a redirect to a short-lived
 * presigned URL (S3). RLS limits the lookup to the workspace in the path, so another workspace's
 * artifact id is a 404.
 */
@Controller('api/w/:ws/artifacts')
@TenantScoped()
export class ArtifactsController {
  constructor(private readonly artifacts: AgentArtifacts) {}

  @Get(':id')
  @Can('workspace:read')
  async download(@Param('id') id: string, @Res() res: Response): Promise<void> {
    const found = await this.artifacts.open(parseUuid(id));
    if (!found) throw new HubHttpError(404, 'NOT_FOUND', 'No such artifact in this workspace');
    res.setHeader('cache-control', 'private, no-store');
    if (found.content.kind === 'redirect') {
      res.redirect(302, found.content.url);
      return;
    }
    res.setHeader('content-type', found.contentType);
    // Never rendered inline as a page of the hub's origin.
    res.setHeader('content-disposition', 'attachment');
    res.status(200).send(found.content.body);
  }
}
