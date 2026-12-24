import { z } from 'zod';
import { WritePlatform } from '../agent-protocol.ts';
import { SocialAccountId } from '../ids.ts';

/** Longest comment a member may save or approve. */
export const DRAFT_MAX_LENGTH = 5000;

/** Postgres stores no NUL character in `text` or `jsonb`: refused as bad input, not stripped. */
const noNul = (s: string): boolean => !s.includes('\u0000');
const NUL_MESSAGE = 'Must not contain NUL characters';

/** The text of a comment, as a member (or their assistant) may save it. */
export const DraftText = z.string().trim().min(1).max(DRAFT_MAX_LENGTH).refine(noNul, NUL_MESSAGE);

/**
 * `PATCH /api/w/:ws/leads/:id/draft` (`draft:edit`) → `Lead`. Saves the comment text of a
 * `detected`, `drafted` or `pending_approval` lead; a `detected` lead without a draft becomes
 * `drafted`. The member must hold the lead, or it must be in the pool (saving claims it);
 * `lead:configure` may edit a lead someone else holds. 409 `CONFLICT` when `version` is stale.
 */
export const DraftEditInput = z.strictObject({
  version: z.number().int().positive(),
  text: DraftText,
});
export type DraftEditInput = z.infer<typeof DraftEditInput>;

/**
 * `POST /api/w/:ws/leads/:id/decide` → `Lead`, the only way to approve, skip or mark a lead posted by hand.
 * - `approve` (`draft:approve`): a `drafted` or `pending_approval` lead becomes `approved`, to be
 *   posted with `accountId`: an account of the lead's platform that the member may post with (see
 *   `PostAccount`). `text`, when given, replaces the draft in the same step.
 * - `skip` (`draft:approve`): a `detected`, `drafted` or `pending_approval` lead becomes `skipped`;
 *   `kind` and `reason` are kept on the lead and go to the audit log.
 * - `posted_manually` (`draft:approve`): the member posted the comment themselves, outside the
 *   hub; a `drafted` or `pending_approval` lead becomes `posted` with `Lead.manualPost` set. `text`,
 *   when given, is what they posted and replaces the draft. No agent posts and no account's budget
 *   is used, but the comment counts in the anti-spam checks of later posts. 409 `CONFLICT` for any
 *   other status (a lead an agent may post or has posted) and while a posting attempt of the lead
 *   may still post.
 *
 * Holding rules as for `DraftEditInput`. 403 `FORBIDDEN` (and an audit entry) for a role without
 * the permission or an account the member may not use; 409 `CONFLICT` when `version` is stale or
 * someone else holds the lead; 409 `WRITES_OFF` when the account's agent has posting turned off; 400 `BAD_INPUT` for a status that cannot be decided, a lead with no
 * draft text, an account of another platform, or a Facebook/Threads comment with a line break
 * (Enter in the comment box sends it).
 */
/**
 * Why a lead was skipped, when the member said: `not_a_lead` the post is not a customer at all.
 * The workspace's latest such posts become examples the lead check learns from.
 */
export const SKIP_KINDS = ['not_a_lead'] as const;
export const SkipKind = z.enum(SKIP_KINDS);
export type SkipKind = z.infer<typeof SkipKind>;

export const DecideInput = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('approve'),
    version: z.number().int().positive(),
    accountId: SocialAccountId,
    text: DraftText.optional(),
  }),
  z.strictObject({
    action: z.literal('skip'),
    version: z.number().int().positive(),
    kind: SkipKind.optional(),
    reason: z.string().trim().max(500).refine(noNul, NUL_MESSAGE).optional(),
  }),
  z.strictObject({
    action: z.literal('posted_manually'),
    version: z.number().int().positive(),
    text: DraftText.optional(),
  }),
]);
export type DecideInput = z.infer<typeof DecideInput>;
export type DecideAction = DecideInput['action'];

/**
 * An account the member may post with: `own` (it runs on an agent the member enrolled), `grant`
 * (a shared account the member was granted) or `admin` (members with `socialAccount:manage` may
 * post with any account of the workspace).
 */
export const PostAccount = z.strictObject({
  id: SocialAccountId,
  platform: WritePlatform,
  handle: z.string(),
  label: z.string().nullable(),
  via: z.enum(['own', 'grant', 'admin']),
});
export type PostAccount = z.infer<typeof PostAccount>;

/** `GET /api/w/:ws/post-accounts` (`draft:approve`): the accounts the caller may post with. */
export const PostAccountList = z.strictObject({ items: z.array(PostAccount) });
export type PostAccountList = z.infer<typeof PostAccountList>;
