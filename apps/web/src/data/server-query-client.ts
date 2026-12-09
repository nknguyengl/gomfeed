import 'server-only';

import { QueryClient } from '@tanstack/react-query';
import { cache } from 'react';

import { queryClientDefaults } from './query-client';

/**
 * One query client per request, shared by the layout and the page: they prefetch into it through
 * the server fetcher, then hand its state to the browser in a `HydrationBoundary`. It never
 * retries: a failed prefetch is left for the browser's own read, which does.
 */
export const getQueryClient = cache(
  () => new QueryClient({ ...queryClientDefaults, defaultOptions: { ...queryClientDefaults.defaultOptions, queries: { ...queryClientDefaults.defaultOptions?.queries, retry: false } } }),
);
