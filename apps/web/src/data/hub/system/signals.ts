import { SignalSnapshot } from '@gomfeed/contracts';

import type { HubFetcher } from '../fetcher';
import { hub } from '../request';

/** `GET /api/system/signals`: the signal room's numbers, counted up to the newest signal. */
export const getSignalSnapshot = (fetcher: HubFetcher, signal?: AbortSignal) => hub(fetcher).get('/system/signals', SignalSnapshot, signal);
