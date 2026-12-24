import { Module, type DynamicModule } from '@nestjs/common';
import { LeadsModule } from '../leads/index.ts';
import { McpController, McpOriginGuard } from './adapters/http/mcp-controller.ts';
import { LeadTools } from './app/lead-tools.ts';
import { McpEndpoint } from './app/mcp-server.ts';

/**
 * MCP: AI assistants read leads and sources, change drafts and mark leads for the member whose API
 * key they hold, through the services of the web app. `collect` and `approval` are the root's own
 * definitions, so their schedules and bots exist once.
 */
@Module({})
export class McpModule {
  static register(collect: DynamicModule, approval: DynamicModule): DynamicModule {
    return {
      module: McpModule,
      imports: [LeadsModule.register(), collect, approval],
      controllers: [McpController],
      providers: [LeadTools, McpEndpoint, McpOriginGuard],
    };
  }
}
