import type { SystemIndustryCoverage } from '@gomfeed/contracts';

/** A priority industry with fewer kinds of source than this is thin. */
export const MIN_SOURCE_KINDS = 2;
/** A priority industry with fewer Facebook groups than this is thin. */
export const MIN_GROUPS = 3;

/** Kinds of enabled source (`channel.action`) in the industry's catalog, Facebook groups one of them. */
export const sourceKinds = (coverage: SystemIndustryCoverage): number => Object.values(coverage.sources).filter((n) => n > 0).length;

/** Enabled sources of every kind. */
export const sourceTotal = (coverage: SystemIndustryCoverage): number => Object.values(coverage.sources).reduce((sum, n) => sum + n, 0);

/** Whether the hub reads too little of an industry kept warm to serve its first workspace well. */
export const isThin = (coverage: SystemIndustryCoverage): boolean => sourceKinds(coverage) < MIN_SOURCE_KINDS || coverage.groups < MIN_GROUPS;
