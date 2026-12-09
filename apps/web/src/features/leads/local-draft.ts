import { z } from 'zod';

// Text a member typed but did not save yet, kept in localStorage per user, workspace and lead so a
// reload, an expired session or a crashed tab does not lose it. `version` is the lead version the
// text was written against: a newer lead means someone changed it in the meantime.

const LocalDraft = z.strictObject({
  text: z.string(),
  version: z.number().int().positive(),
});
export type LocalDraft = z.infer<typeof LocalDraft>;

export interface LocalDraftKey {
  userId: string;
  ws: string;
  leadId: string;
}

export const localDraftStorageKey = ({ userId, ws, leadId }: LocalDraftKey) => `lead-draft:${userId}:${ws}:${leadId}`;

/** The unsaved text of the lead, or null when there is none (or storage is unavailable or corrupt). */
export function readLocalDraft(key: LocalDraftKey): LocalDraft | null {
  try {
    const raw = localStorage.getItem(localDraftStorageKey(key));
    if (raw === null) return null;
    const parsed = LocalDraft.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Best effort: with storage disabled or full the text only lives in the page. */
export function writeLocalDraft(key: LocalDraftKey, draft: LocalDraft): void {
  try {
    localStorage.setItem(localDraftStorageKey(key), JSON.stringify(draft));
  } catch {
    // Storage disabled or over quota; nothing else to fall back to.
  }
}

export function clearLocalDraft(key: LocalDraftKey): void {
  try {
    localStorage.removeItem(localDraftStorageKey(key));
  } catch {
    // Storage disabled: there is nothing stored to remove.
  }
}
