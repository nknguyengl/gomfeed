import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import type { z } from 'zod';
import type { TenantDb } from '../../../platform/db/with-tenant.ts';
import { reportError } from '../../../platform/error-reporting.ts';
import type { Logger } from '../../../platform/logger.ts';
import { AuditedDenial, recordDenial, type DenialAudit } from '../../../platform/nest/audited-denial.ts';
import { TENANT_DB } from '../../../platform/nest/db-tokens.ts';
import { mapError } from '../../../platform/nest/error-filter.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { LOGGER, PERMISSION_CHECKER, type ApiKeyPrincipal, type PermissionChecker } from '../../../platform/nest/tokens.ts';
import { RateLimiter } from '../../../platform/rate-limiter.ts';
import { isToolName, TOOL_NAMES, TOOLS, type ToolName, type ToolSpec } from '../domain/tool-catalog.ts';
import { LeadTools } from './lead-tools.ts';

const INSTRUCTIONS =
  'Gomfeed finds people on social networks who need what this workspace sells (leads) and drafts replies to them. You read leads and may, when the key allows it, change drafts or mark leads. You can never approve or post: a person does that in Gomfeed.';

type ToolResult = { content: { type: 'text'; text: string }[]; structuredContent?: Record<string, unknown>; isError?: true };

/**
 * The MCP server behind `/api/mcp`, without sessions: each request gets a server holding only the
 * tools its key may use. A call runs in a tenant transaction of its own; a failed one is rolled
 * back, then told to the assistant as a result, never with internals.
 */
@Injectable()
export class McpEndpoint implements OnApplicationShutdown {
  /** Audit entries of calls to tools the key may not use: a looping assistant must not fill the log. */
  private readonly denials = new RateLimiter(1);
  private readonly handler;

  constructor(
    private readonly tools: LeadTools,
    private readonly tenant: TenantTx,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(PERMISSION_CHECKER) private readonly can: PermissionChecker,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {
    this.handler = createMcpHandler(({ authInfo }) => this.serverFor(authInfo?.extra?.['caller'] as ApiKeyPrincipal), { responseMode: 'json' });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.handler.close();
  }

  /** Answers one JSON-RPC message, already parsed, of the member `caller`. */
  async handle(caller: ApiKeyPrincipal, headers: Headers, message: Record<string, unknown>): Promise<Response> {
    await this.auditForbiddenCall(caller, message);
    const request = new Request('http://hub/api/mcp', { method: 'POST', headers, body: JSON.stringify(message) });
    // The key itself goes no further than the guard that checked it.
    return this.handler.fetch(request, { authInfo: { token: '', clientId: caller.keyId, scopes: [...caller.scopes], extra: { caller } } });
  }

  private mayUse(caller: ApiKeyPrincipal, name: ToolName): boolean {
    const { scope, permission } = TOOLS[name];
    return caller.scopes.includes(scope) && this.can(caller.role, permission);
  }

  /** The SDK answers a call to a tool it was not given as unknown; the attempt is still worth a trace. */
  private async auditForbiddenCall(caller: ApiKeyPrincipal, message: Record<string, unknown>): Promise<void> {
    if (message['method'] !== 'tools/call') return;
    const name = (message['params'] as { name?: unknown } | null | undefined)?.name;
    if (!isToolName(name) || this.mayUse(caller, name) || !this.denials.take(`${caller.keyId}:${name}`)) return;
    await recordDenial(this.tenantDb, this.logger, caller.workspaceId, this.denial(caller, name));
  }

  private denial(caller: ApiKeyPrincipal, name: ToolName): DenialAudit {
    return {
      actor: { type: 'user', id: caller.userId },
      action: 'api_key.tool_denied',
      target: caller.keyId,
      metadata: { tool: name, scope: TOOLS[name].scope, permission: TOOLS[name].permission, role: caller.role, memberId: caller.memberId },
    };
  }

  private serverFor(caller: ApiKeyPrincipal): McpServer {
    const server = new McpServer({ name: 'gomfeed', title: 'Gomfeed', version: '1.0.0' }, { instructions: INSTRUCTIONS });
    for (const name of TOOL_NAMES) {
      if (!this.mayUse(caller, name)) continue;
      const tool: ToolSpec = TOOLS[name];
      server.registerTool(
        name,
        { title: tool.title, description: tool.description, inputSchema: tool.input, outputSchema: tool.output, annotations: tool.annotations },
        // The SDK parsed `input` with the tool's own schema.
        (input: unknown) => this.call(caller, name, tool.output, () => (this.tools[name] as (c: ApiKeyPrincipal, i: unknown) => Promise<unknown>).call(this.tools, caller, input)),
      );
    }
    return server;
  }

  /**
   * One tool call, in its own transaction. Errors end here, after the rollback: the SDK would copy
   * the message of one it caught (an SQL statement, a path) into its answer.
   */
  private async call(caller: ApiKeyPrincipal, name: ToolName, output: z.ZodType, run: () => Promise<unknown>): Promise<ToolResult> {
    try {
      if (!this.mayUse(caller, name)) throw new AuditedDenial('This API key may not use this tool', this.denial(caller, name));
      const result = await this.tenantDb.withTenant(caller.workspaceId, (tx) =>
        this.tenant.run(caller.workspaceId, tx, async () => output.parse(await run()) as Record<string, unknown>),
      );
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    } catch (err) {
      if (err instanceof AuditedDenial) await recordDenial(this.tenantDb, this.logger, caller.workspaceId, err.audit);
      const { status, code, message } = mapError(err);
      if (status >= 500) {
        this.logger.error({ err, tool: name }, 'MCP tool failed');
        if (status !== 503) reportError(err);
      }
      return { content: [{ type: 'text', text: `${code}: ${message}` }], isError: true };
    }
  }
}
