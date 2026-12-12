import { z } from 'zod';

/**
 * What `gomfeed <command> --json` prints on stdout, for programs that drive the CLI (the desktop app).
 * Additive only: new fields may appear, existing ones keep their meaning. Errors stay on stderr as
 * `CODE: message`, with the same exit codes as without `--json`.
 */

/** A profile's login state as read from its open Chrome window. `networks` is null while it is unknown (window closed or unreadable). */
export const ProfileLoginJson = z.object({
  name: z.string(),
  windowOpen: z.boolean(),
  networks: z.array(z.string()).nullable(),
});
export type ProfileLoginJson = z.infer<typeof ProfileLoginJson>;

/** `gomfeed status --json`. Not logged in: only `loggedIn: false` and `version`, exit 0. */
export const AgentStatusJson = z.discriminatedUnion('loggedIn', [
  z.object({
    loggedIn: z.literal(false),
    version: z.string(),
    /** Where the agent would keep its data, so a program can still remove it. Missing from older engines. */
    dataDir: z.string().optional(),
    localDir: z.string().optional(),
  }),
  z.object({
    loggedIn: z.literal(true),
    version: z.string(),
    agentId: z.string(),
    workspaceId: z.string(),
    hubUrl: z.string(),
    running: z.boolean(),
    pid: z.number().int().nullable(),
    writes: z.boolean(),
    dataDir: z.string(),
    /** The Chrome profiles and the update area: the data dir except on Windows. Missing from older engines. */
    localDir: z.string().optional(),
    logsDir: z.string(),
    /** `chromeProfile`: whether the profile has its Chrome directory yet (jobs on one without it report NEED_LOGIN). */
    profiles: z.array(z.object({ name: z.string(), chromeProfile: z.boolean() })),
    /** Results waiting for the hub; null while the agent runs (it owns the journal then). */
    pending: z.number().int().nullable(),
    /** Whether the background service starts at login. Missing from engines before it was added. */
    autostart: z.enum(['on', 'off', 'not set up']).optional(),
  }),
]);
export type AgentStatusJson = z.infer<typeof AgentStatusJson>;

export const DoctorCheckJson = z.object({
  name: z.string(),
  status: z.enum(['ok', 'warn', 'fail']),
  detail: z.string(),
});
export type DoctorCheckJson = z.infer<typeof DoctorCheckJson>;

/** `gomfeed doctor --json`. Exit 1 when a check fails, as without `--json`. */
export const DoctorJson = z.object({
  checks: z.array(DoctorCheckJson),
  profiles: z.array(ProfileLoginJson),
});
export type DoctorJson = z.infer<typeof DoctorJson>;

/** `gomfeed profile status [<name>] --json`: the light poll; reads only open windows' cookie names. */
export const ProfileStatusJson = z.object({
  profiles: z.array(ProfileLoginJson),
});
export type ProfileStatusJson = z.infer<typeof ProfileStatusJson>;

/** `gomfeed auth status --json`. `credentialsError` is null when the credentials are readable, else why they are not. */
export const AuthStatusJson = z.discriminatedUnion('loggedIn', [
  z.object({ loggedIn: z.literal(false) }),
  z.object({
    loggedIn: z.literal(true),
    agentId: z.string(),
    workspaceId: z.string(),
    url: z.string(),
    profiles: z.array(z.string()),
    credentialsError: z.string().nullable(),
    /** Asked from the hub: null when it could not be reached or is too old; missing from older engines. */
    workspaceName: z.string().nullable().optional(),
    ownerName: z.string().nullable().optional(),
  }),
]);
export type AuthStatusJson = z.infer<typeof AuthStatusJson>;

/**
 * What happened to the agent this machine had before a `login --force --revoke-previous`. `kept`: it
 * could not be revoked (hub unreachable or too old, login unreadable) and stays until revoked on the web.
 */
export const PreviousAgentJson = z.object({
  agentId: z.string().nullable(),
  outcome: z.enum(['revoked', 'alreadyGone', 'kept']),
  reason: z.string().nullable(),
});
export type PreviousAgentJson = z.infer<typeof PreviousAgentJson>;

/** `gomfeed login --json`: the last line of stdout, after the approval URL lines. */
export const LoginResultJson = z.object({
  agentId: z.string(),
  workspaceId: z.string(),
  profiles: z.array(z.string()),
  previous: PreviousAgentJson.nullable(),
});
export type LoginResultJson = z.infer<typeof LoginResultJson>;

/** `gomfeed profile add|remove <name> --json`: the agent's profiles afterwards, the last line of stdout. */
export const ProfileListJson = z.object({ profiles: z.array(z.string()) });
export type ProfileListJson = z.infer<typeof ProfileListJson>;
