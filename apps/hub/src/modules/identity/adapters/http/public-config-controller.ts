import { Controller, Get, Inject } from '@nestjs/common';
import { PublicConfig } from '@gomfeed/contracts';
import type { RuntimeConfig } from '../../../../platform/config.ts';
import { Public } from '../../../../platform/nest/scope-decorators.ts';
import { HUB_CONFIG } from '../../../../platform/nest/tokens.ts';

/**
 * What a signed-out page needs to know about the hub: whether it sends mail (password reset exists
 * only then), where to ask for help, and which sign-in providers are on. Signing up is always open.
 */
@Controller('api')
export class PublicConfigController {
  constructor(@Inject(HUB_CONFIG) private readonly config: RuntimeConfig) {}

  @Get('public-config')
  @Public()
  get(): PublicConfig {
    const social = this.config.SOCIAL;
    return PublicConfig.parse({
      mail: this.config.MAIL !== null,
      supportUrl: this.config.HUB_SUPPORT_URL ?? null,
      socialProviders: (['google', 'facebook'] as const).filter((provider) => social[provider] !== null),
    });
  }
}
