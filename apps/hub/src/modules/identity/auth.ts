import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { organization } from 'better-auth/plugins';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import * as authSchema from './auth-schema.ts';

export type OrganizationOptions = NonNullable<Parameters<typeof organization>[0]>;

/**
 * The soft-delete marker of a workspace. Set by the hub's own delete route, never by a client
 * (`input: false`); every entry point treats a marked workspace as gone until the purge removes it.
 */
const ORGANIZATION_FIELDS = {
  deletedAt: { type: 'date', required: false, input: false },
  deletedBy: { type: 'string', required: false, input: false },
} as const;

export interface AuthSettings<O extends OrganizationOptions = OrganizationOptions> {
  /** BETTER_AUTH_SECRET */
  secret: string;
  /** BETTER_AUTH_URL */
  baseURL: string;
  /** Extra better-auth options (organization hooks, access control, trusted origins, …). */
  extend?: Partial<Omit<BetterAuthOptions, 'secret' | 'baseURL' | 'database' | 'advanced'>>;
  /** Options for the organization plugin (hooks, roles, invitation limits). */
  organization?: O;
}

/**
 * Builds the better-auth instance on the hub_app pool. Auth tables live in `public` without RLS:
 * sign-in and invitation acceptance happen before a tenant is known.
 *
 * Ids are uuids (`generateId: 'uuid'`), so `organization.id` is the `workspace_id` of every
 * tenant table. Exception: `session.active_organization_id` is `text` with no FK, so the tenant
 * middleware must validate it as a uuid and check membership before calling `withTenant`.
 */
export function createAuth<O extends OrganizationOptions>(appPool: pg.Pool, settings: AuthSettings<O>) {
  const db = drizzle({ client: appPool, schema: authSchema });
  return betterAuth({
    ...settings.extend,
    secret: settings.secret,
    baseURL: settings.baseURL,
    database: drizzleAdapter(db, { provider: 'pg', schema: authSchema }),
    emailAndPassword: { enabled: true, ...settings.extend?.emailAndPassword },
    advanced: { database: { generateId: 'uuid' } },
    plugins: [
      organization({
        ...settings.organization,
        // better-auth's own delete removes the workspace at once, without the retention period.
        disableOrganizationDeletion: true,
        schema: { organization: { additionalFields: ORGANIZATION_FIELDS } },
      }),
      ...(settings.extend?.plugins ?? []),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
