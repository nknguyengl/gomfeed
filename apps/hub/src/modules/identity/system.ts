// Decorator-free entry point for the `hub` CLI: it runs straight from source (`node src/cli.ts`)
// without a build, so nothing reachable from here may import Nest.
export {
  createSystemAdmin,
  GroupDiscoveryError,
  IndustryChangeError,
  IndustryNotPendingError,
  IndustrySourceError,
  WorkspaceNotFoundError,
  WorkspaceNotRestorableError,
  type DeletedWorkspace,
  type GroupReport,
  type IndustryListing, type IndustrySourceListing, type PoolFeedListing, type SecretCheck, type SystemAdmin, type UserListing } from './system-admin.ts';
