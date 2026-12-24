// Public surface of the identity module for the composition root and later modules.
export { hasPermission, hasPermissionName, permissionsOf, type Permissions } from './access-control.ts';
export type { MemberLeavingHandler, MemberRemovedEvent, MemberRemovedHandler, IdentityEvents, WorkspaceCreatedEvent } from './app/identity-events.ts';
export { DEFAULT_TIMEZONE, WORKSPACE_ROLES, type WorkspaceRole } from './domain/workspace-rules.ts';
export { IDENTITY_EVENTS, IdentityModule, type IdentityAuth } from './identity-module.ts';
export { authFetchHandler } from './adapters/http/auth-handler.ts';
export { MemberLinks, type LinkChannelInfo, type LinkedMember, type UnlinkedHandler } from './app/member-links.ts';
export { normalizeLinkCode } from './app/link-codes.ts';
// For the MCP endpoint, whose keys may mark only so many leads a day.
export { ApiKeys } from './app/api-keys.ts';
