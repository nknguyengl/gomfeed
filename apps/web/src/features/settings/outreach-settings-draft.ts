import { isWritePlatform, type OutreachSettings, OutreachSettingsInput, type SocialAccount, WRITE_PLATFORMS, type WritePlatform } from '@gomfeed/contracts';
import type { z } from 'zod';

import { percentText, scoreOfPercent } from '@/lib/percent';

/** The outreach settings as edited: the threshold is text until checked, accounts are picked per platform. */
export interface OutreachSettingsDraft {
  start: number;
  end: number;
  autoPost: boolean;
  threshold: string;
  /** Account id picked for auto-post on each platform that posts; '' or missing: none. */
  accounts: Partial<Record<WritePlatform, string>>;
  /** The member ticked the ToS risk box in this form. */
  acceptTos: boolean;
}

/** Why a field was refused: a check of the form, or the hub schema's issue (worded by the error map). */
export type OutreachSettingsIssue = { code: 'sameHours' | 'thresholdRange' | 'tosRequired' } | { code: 'schema'; message: string };
export type OutreachSettingsErrors = Partial<Record<'activeHours' | 'threshold' | 'autoPost', OutreachSettingsIssue>>;
export type OutreachSettingsResult = { ok: true; value: OutreachSettingsInput } | { ok: false; errors: OutreachSettingsErrors };

export function outreachSettingsDraftOf(settings: OutreachSettings, accounts: readonly SocialAccount[]): OutreachSettingsDraft {
  const picked: Partial<Record<WritePlatform, string>> = {};
  for (const id of settings.autoPost.accounts) {
    const account = accounts.find((a) => a.id === id);
    if (account && isWritePlatform(account.platform)) picked[account.platform] = account.id;
  }
  return {
    start: settings.activeHours[0],
    end: settings.activeHours[1],
    autoPost: settings.autoPost.enabled,
    threshold: percentText(settings.autoPost.threshold),
    accounts: picked,
    acceptTos: false,
  };
}

/** Whether two drafts would save the same settings: an account set to '' counts as none picked. */
export function sameOutreachSettingsDraft(a: OutreachSettingsDraft, b: OutreachSettingsDraft): boolean {
  const canon = ({ accounts, ...rest }: OutreachSettingsDraft) =>
    JSON.stringify([rest, WRITE_PLATFORMS.map((platform) => accounts[platform] || '')]);
  return canon(a) === canon(b);
}

/** `tosAccepted`: someone already accepted the risk in this workspace, so it is not sent again. */
export function parseOutreachSettings(draft: OutreachSettingsDraft, tosAccepted: boolean, errorMap?: z.core.$ZodErrorMap): OutreachSettingsResult {
  const errors: OutreachSettingsErrors = {};
  if (draft.start === draft.end) errors.activeHours = { code: 'sameHours' };
  const threshold = scoreOfPercent(draft.threshold);
  if (threshold === null) errors.threshold = { code: 'thresholdRange' };
  if (draft.autoPost && !tosAccepted && !draft.acceptTos) errors.autoPost = { code: 'tosRequired' };
  if (Object.keys(errors).length > 0 || threshold === null) return { ok: false, errors };

  const accounts = WRITE_PLATFORMS.map((p) => draft.accounts[p]).filter((id): id is string => !!id);
  const parsed = OutreachSettingsInput.safeParse(
    {
      activeHours: [draft.start, draft.end],
      autoPost: { enabled: draft.autoPost, threshold, accounts },
      ...(draft.acceptTos && !tosAccepted ? { acceptTos: true } : {}),
    },
    errorMap ? { error: errorMap } : undefined,
  );
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, errors: { autoPost: { code: 'schema', message: parsed.error.issues[0]?.message ?? '' } } };
}
