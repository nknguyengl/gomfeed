// Decorator-free surface for the `hub` CLI (import of the legacy collector, cutover): it runs
// straight from source, so nothing reachable from here may import Nest.
export { checkSourceSpec, canonicalParams, poolFeedLabel, runWarningsOf } from './domain/source-rules.ts';
export { groupCandidates, groupCandidateScores, groupDiscoveryIndustries, groupSearches, industrySources, itemPoolFeeds, itemSources, itemTopics, items, itemVersions, legacyIdMap, poolFeeds, poolItemFeeds, poolItemLabels, poolItems, poolFeedOptouts, poolLlmCalls, poolSubscriptions, runs, sources } from './schema.ts';
export { lockPoolRevs } from './app/pool-revs.ts';
// For the system admin (the industry source catalog) and the leads module (saving the industry).
export { addSuggestedSources, checkSystemSource, industryCatalogSources, type SystemSourceSpec } from './app/system-sources.ts';
export { lockItemRevs } from './app/item-revs.ts';
export { storableText, storableDeep } from './domain/item-mapping.ts';
// Data migrations of the collect module (`hub system backfill <name>`).
export { removeServerTiktok } from './backfills/remove-server-tiktok.ts';
