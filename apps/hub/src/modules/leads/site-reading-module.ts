import { Module, type DynamicModule } from '@nestjs/common';
import type { RuntimeConfig } from '../../platform/config.ts';
import type { Logger } from '../../platform/logger.ts';
import { HUB_CONFIG, LOGGER } from '../../platform/nest/tokens.ts';
import { createFacebookPageReader } from './adapters/facebook-page-reader.ts';
import { createFirecrawlReader } from './adapters/firecrawl-site-reader.ts';
import { combineSiteReaders } from './adapters/site-readers.ts';
import { SITE_READER, type SiteReader } from './app/site-reader.ts';

export interface SiteReadingOptions {
  /** Replaces the hub's reader (tests); null: links are not read. */
  reader?: SiteReader | null;
}

/**
 * The page reader behind industry suggestions from a link. Global and registered from the root
 * with its options, because `LeadsModule.register()` shares one definition across importers.
 * Without `HUB_FIRECRAWL_API_KEY` it provides null, and the hub reads no link at all.
 */
@Module({})
export class SiteReadingModule {
  static register(options: SiteReadingOptions = {}): DynamicModule {
    return {
      module: SiteReadingModule,
      global: true,
      providers: [
        options.reader !== undefined
          ? { provide: SITE_READER, useValue: options.reader }
          : {
              provide: SITE_READER,
              useFactory: (config: RuntimeConfig, logger: Logger): SiteReader | null =>
                config.FIRECRAWL
                  ? combineSiteReaders({
                      website: createFirecrawlReader({ ...config.FIRECRAWL, logger }),
                      facebookPage: createFacebookPageReader({ logger }),
                    })
                  : null,
              inject: [HUB_CONFIG, LOGGER],
            },
      ],
      exports: [SITE_READER],
    };
  }
}
