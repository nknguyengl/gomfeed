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
  z.object({ loggedIn: z.literal(false), version: z.string() }),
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
    logsDir: z.string(),
    /** `chromeProfile`: whether the profile has its Chrome directory yet (jobs on one without it report NEED_LOGIN). */
    profiles: z.array(z.object({ name: z.string(), chromeProfile: z.boolean() })),
    /** Results waiting for the hub; null while the agent runs (it owns the journal then). */
    pending: z.number().int().nullable(),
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
  }),
]);
export type AuthStatusJson = z.infer<typeof AuthStatusJson>;
