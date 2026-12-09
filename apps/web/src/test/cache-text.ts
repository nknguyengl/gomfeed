import type { QueryClient } from '@tanstack/react-query';

/** Everything the query client still holds (query data, mutation variables and results), as one string to search. */
export function cacheText(qc: QueryClient): string {
  const queries = qc.getQueryCache().getAll().map((q) => q.state.data);
  const mutations = qc.getMutationCache().getAll().map((m) => [m.state.variables, m.state.data]);
  return JSON.stringify([queries, mutations]);
}
