import 'server-only';

import type { PublicConfig } from '@gomfeed/contracts';
import { unstable_rethrow } from 'next/navigation';
import { cache } from 'react';

import { getPublicConfig } from './hub/public-config';
import { serverFetcher } from './hub/server-fetcher';

/**
 * The hub's public config, read once per request; null when the hub cannot be read, so the page
 * around what it feeds (the front page, a guide) still opens. The failure is logged.
 */
const readPublicConfig = cache(async (): Promise<PublicConfig | null> => {
  try {
    return await getPublicConfig(serverFetcher);
  } catch (error) {
    unstable_rethrow(error);
    console.error('The support link could not be read from /api/public-config', error);
    return null;
  }
});

/** The hub's support link (`HUB_SUPPORT_URL`); null when none is set or the hub cannot be read, and the support entry is then hidden. */
export const getSupportUrl = cache(async (): Promise<string | null> => (await readPublicConfig())?.supportUrl ?? null);

