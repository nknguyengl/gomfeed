/** Reads of better-auth's tables before a tenant is bound (`AuthTables`). */
export const AUTH_TABLES = Symbol('AUTH_TABLES');
/** In-process `member.removed` subscriptions (`IdentityEvents`); later modules subscribe. */
export const IDENTITY_EVENTS = Symbol('IDENTITY_EVENTS');
/** The system admin service (`SystemAdmin`) on the back office's own hub_system pool; never exported by the module. */
export const SYSTEM_ADMIN = Symbol('SYSTEM_ADMIN');
/** Back-office reads across workspaces (`SystemReads`) on the same pool; never exported by the module. */
export const SYSTEM_READS = Symbol('SYSTEM_READS');
/** Back-office reads of the signal log (`SystemSignals`) on the same pool; never exported by the module. */
export const SYSTEM_SIGNALS = Symbol('SYSTEM_SIGNALS');
/** API keys before a tenant is bound (`ApiKeyAccess`): the check of a key, and the revocation of all of a user's. */
export const API_KEY_ACCESS = Symbol('API_KEY_ACCESS');
