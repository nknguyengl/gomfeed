import {
  All,
  Controller,
  ForbiddenException,
  Inject,
  Injectable,
  Post,
  Req,
  Res,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Request as ExpressRequest, Response as ExpressResponse } from 'express';
import type { RuntimeConfig } from '../../../../platform/config.ts';
import { HubHttpError } from '../../../../platform/nest/error-filter.ts';
import { ApiKeyOnly, Public } from '../../../../platform/nest/scope-decorators.ts';
import { HUB_CONFIG, type ApiKeyPrincipal, type HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { McpEndpoint } from '../../app/mcp-server.ts';

/**
 * A browser names the page a request comes from; assistants send no `Origin`. A page of another
 * site must not reach a hub on the visitor's own machine, whatever it knows (DNS rebinding).
 */
@Injectable()
export class McpOriginGuard implements CanActivate {
  constructor(@Inject(HUB_CONFIG) private readonly config: RuntimeConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const { origin } = context.switchToHttp().getRequest<ExpressRequest>().headers;
    if (origin !== undefined && !this.config.HUB_TRUSTED_ORIGINS.includes(origin)) throw new ForbiddenException('Forbidden');
    return true;
  }
}

/** Methods whose answer is an endless stream. The endpoint has nothing to push and holds no connection open. */
const STREAMS = new Set(['subscriptions/listen', 'events/stream']);
/** Request headers that describe the body as it was sent, or carry a credential: not for the SDK. */
const NOT_FORWARDED = new Set(['authorization', 'cookie', 'content-length', 'content-encoding', 'transfer-encoding', 'connection', 'host']);

function callerOf(req: ExpressRequest & HubRequestFields): ApiKeyPrincipal {
  const { workspaceId, memberId, userId, role, apiKey } = req.tenant ?? {};
  if (!workspaceId || !memberId || !userId || !role || !apiKey) throw new Error('MCP route reached without an API key');
  return { keyId: apiKey.id, scopes: apiKey.scopes, workspaceId, memberId, userId, role };
}

/** `POST /api/mcp`: one JSON-RPC message of the Model Context Protocol, answered as JSON. */
@Controller('api/mcp')
@UseGuards(McpOriginGuard)
export class McpController {
  constructor(private readonly endpoint: McpEndpoint) {}

  @Post()
  @ApiKeyOnly()
  async post(@Req() req: ExpressRequest & HubRequestFields, @Res() res: ExpressResponse): Promise<void> {
    const message: unknown = req.body;
    if (typeof message !== 'object' || message === null || Array.isArray(message)) {
      throw new HubHttpError(400, 'BAD_INPUT', 'Send one JSON-RPC message as application/json');
    }
    const { id, method } = message as { id?: unknown; method?: unknown };
    if (typeof method === 'string' && STREAMS.has(method)) {
      res.json({ jsonrpc: '2.0', id: id ?? null, error: { code: -32601, message: 'Method not found' } });
      return;
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === 'string' && !NOT_FORWARDED.has(name)) headers.set(name, value);
    }
    const answer = await this.endpoint.handle(callerOf(req), headers, message as Record<string, unknown>);
    res.status(answer.status);
    answer.headers.forEach((value, name) => res.setHeader(name, value));
    res.setHeader('cache-control', 'no-store');
    res.end(Buffer.from(await answer.arrayBuffer()));
  }

  /** No stream to open and no session to end. */
  @All()
  @Public()
  other(@Res() res: ExpressResponse): void {
    res.setHeader('allow', 'POST');
    throw new HubHttpError(405, 'BAD_INPUT', 'Use POST');
  }
}
