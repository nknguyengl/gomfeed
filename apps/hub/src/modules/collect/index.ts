// Public surface of the collect module for the composition root and the modules built on items.
export { CollectModule, type CollectOptions } from './collect-module.ts';
// For the MCP endpoint, which lists the workspace's own sources.
export { SourcesService } from './app/sources-service.ts';
export { CollectRunner, RSSHUB_CONCURRENCY, type TickSummary, WORKSPACE_SLOTS } from './app/collect-runner.ts';
export { CLASSIFY_MAX_ATTEMPTS, ItemStore } from './app/item-store.ts';
export { RsshubFetchError, type RsshubFeed, type RsshubFetcher } from './adapters/rsshub-client.ts';
export type { DataItem } from './domain/item-mapping.ts';
export { items, poolItemLabels, poolLlmCalls } from './schema.ts';
export { lockPoolRevs } from './app/pool-revs.ts';
export { POOL_SEED_DAYS, POOL_SEED_MAX, seedFromPool } from './app/pool-seed.ts';
// For discovery, which probes public groups through the same reader and slots as pool reads.
export { RSSHUB_FETCHER } from './app/collect-runner.ts';
export { RsshubSlots } from './app/rsshub-slots.ts';
export { readPublic, type ReadOutcome } from './app/public-read.ts';
