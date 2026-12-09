import type { QueryClientConfig } from '@tanstack/react-query';

import { HubError } from './hub/errors';

/** The cache settings the server's per-request client and the browser's client share. */
export const queryClientDefaults: QueryClientConfig = {
  defaultOptions: {
    queries: {
      // Long enough that the browser does not refetch what the server just prefetched.
      staleTime: 30_000,
      // An answer from the hub is final; only a failure that never reached it is worth retrying.
      retry: (count, error) => !(error instanceof HubError) && count < 2,
    },
  },
};
