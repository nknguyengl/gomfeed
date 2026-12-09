import { PublicConfig } from '@gomfeed/contracts';

import type { HubFetcher } from './fetcher';
import { hub } from './request';

/** `GET /api/public-config` (no session): what a signed-out page needs, such as whether signing up takes a code. */
export const getPublicConfig = (fetcher: HubFetcher, signal?: AbortSignal) => hub(fetcher).get('/public-config', PublicConfig, signal);
