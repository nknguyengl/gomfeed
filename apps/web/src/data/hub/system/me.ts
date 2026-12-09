import { SystemMe } from '@gomfeed/contracts';

import type { HubFetcher } from '../fetcher';
import { hub } from '../request';

/** `GET /api/system/me`: the system admin signed in to the back office; 404 for anyone else. */
export const getSystemMe = (fetcher: HubFetcher, signal?: AbortSignal) => hub(fetcher).get('/system/me', SystemMe, signal);
