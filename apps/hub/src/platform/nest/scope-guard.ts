import {
  Injectable,
  InternalServerErrorException,
  type CanActivate,
  type ExecutionContext,
  type OnModuleInit,
} from '@nestjs/common';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { SCOPE_METADATA, type RouteScope } from './scope-decorators.ts';

/** Nest's own metadata key on handler methods carrying `@Get()`, `@Post()`, … (`PATH_METADATA`). */
const ROUTE_PATH_METADATA = 'path';

/** The scope of a route, or an error text when it has none or two that disagree. */
function scopeOf(reflector: Reflector, handler: Function, controller: Function): RouteScope | string {
  const own = reflector.get<RouteScope | undefined>(SCOPE_METADATA, handler);
  const inherited = reflector.get<RouteScope | undefined>(SCOPE_METADATA, controller);
  if (own && inherited && own !== inherited) return `declares both @${inherited} (class) and @${own} (method)`;
  return own ?? inherited ?? 'declares no scope decorator';
}

const SCOPES: ReadonlySet<string> = new Set<RouteScope>(['tenant', 'tenant-only', 'signed-in', 'agent', 'agent-only', 'api-key', 'system', 'public']);
const isScope = (value: string): value is RouteScope => SCOPES.has(value);

/**
 * Global guard (APP_GUARD), runs before every route guard: a route must declare exactly one of
 * `@TenantScoped`, `@TenantOnly`, `@SignedIn`, `@AgentScoped`, `@AgentOnly`, `@ApiKeyOnly`,
 * `@SystemScoped`, `@Public`. A route that forgot is refused with 500 instead of silently running without authentication.
 */
@Injectable()
export class ScopeGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const scope = scopeOf(this.reflector, context.getHandler(), context.getClass());
    if (!isScope(scope)) throw new InternalServerErrorException('Route has no access scope');
    return true;
  }
}

export interface UnscopedRoute {
  controller: string;
  method: string;
  problem: string;
}

/** Every controller route without exactly one scope; used at boot and by the meta-test. */
export function findUnscopedRoutes(discovery: DiscoveryService, scanner: MetadataScanner, reflector: Reflector): UnscopedRoute[] {
  const problems: UnscopedRoute[] = [];
  for (const wrapper of discovery.getControllers()) {
    const controller = wrapper.metatype as Function | undefined;
    const prototype = controller?.prototype as Record<string, unknown> | undefined;
    if (!controller || !prototype) continue;
    for (const method of scanner.getAllMethodNames(prototype)) {
      const handler = prototype[method];
      if (typeof handler !== 'function' || Reflect.getMetadata(ROUTE_PATH_METADATA, handler) === undefined) continue;
      const scope = scopeOf(reflector, handler, controller);
      if (!isScope(scope)) problems.push({ controller: controller.name, method, problem: scope });
    }
  }
  return problems;
}

/** Refuses to boot an app that has a route without a scope, so the 500 above never ships. */
@Injectable()
export class ScopeAudit implements OnModuleInit {
  constructor(
    private readonly discovery: DiscoveryService,
    private readonly scanner: MetadataScanner,
    private readonly reflector: Reflector,
  ) {}

  onModuleInit(): void {
    const problems = findUnscopedRoutes(this.discovery, this.scanner, this.reflector);
    if (problems.length > 0) {
      const list = problems.map((p) => `${p.controller}.${p.method} ${p.problem}`).join('; ');
      throw new Error(`routes without an access scope: ${list}`);
    }
  }
}
