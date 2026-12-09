import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { HealthProbe } from './health-probe.ts';
import { NotifyHub } from './notify-hub.ts';
import { Public } from './scope-decorators.ts';

/** Probe for compose and the reverse proxy; 503 while draining or when the database is unreachable. */
@Controller()
export class HealthController {
  constructor(
    private readonly hub: NotifyHub,
    private readonly probe: HealthProbe,
  ) {}

  @Get('healthz')
  @Public()
  async health(): Promise<{ ok: true }> {
    if (this.hub.isDraining) throw new ServiceUnavailableException('Shutting down');
    if (!(await this.probe.ready())) throw new ServiceUnavailableException('Database unavailable');
    return { ok: true };
  }
}
