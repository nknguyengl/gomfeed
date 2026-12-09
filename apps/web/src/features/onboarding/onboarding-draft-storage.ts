import { CompanyCard, CreateWorkspaceInput, IndustrySuggestion } from '@gomfeed/contracts';
import { z } from 'zod';

// The onboarding wizard as it was left, kept in sessionStorage per user and workspace (`new` for the
// wizard that creates its workspace when it saves) so a reload,
// or a phone browser dropping the tab from memory, does not lose the description typed, the research
// result or the step. sessionStorage, not localStorage: the draft ends with the tab and does not stay
// behind on a shared computer.

/** Bumped whenever the stored shape changes: an older draft is then ignored rather than misread. */
export const ONBOARDING_DRAFT_VERSION = 3;

const PREFIX = 'onboarding-draft:';

/** The draft key of the wizard that creates its workspace when it saves. */
export const NEW_WORKSPACE_DRAFT = 'new';

/**
 * The wizard's views before the run: the new workspace's name (only when it has none yet), the
 * input, the research, the profile to confirm, the keywords to check.
 */
export const OnboardingView = z.enum(['name', 'what', 'research', 'confirm', 'sources']);
export type OnboardingView = z.infer<typeof OnboardingView>;

/** The editable copy of a suggestion. */
export interface ResultDraft {
  suggestion: IndustrySuggestion;
  company: CompanyCard;
  keywords: string[];
  excludeKeywords: string[];
}

export interface OnboardingInput {
  text: string;
  extra: string;
  buyerWords: string;
  notBuyers: string;
}

/** The workspace the wizard will create: what the first step asked. */
export type NewWorkspace = CreateWorkspaceInput;

export interface OnboardingSnapshot {
  view: OnboardingView;
  input: OnboardingInput;
  draft: ResultDraft | null;
  /** The new workspace's name and time zone; null when the wizard runs in a workspace, or before its first step. */
  workspace: NewWorkspace | null;
  /** The workspace a save already created, so a save after a reload does not create another. */
  workspaceId: string | null;
}

const Stored = z.strictObject({
  version: z.literal(ONBOARDING_DRAFT_VERSION),
  view: OnboardingView,
  // A draft stored before the questions about clients reads them as unanswered.
  input: z.strictObject({ text: z.string(), extra: z.string(), buyerWords: z.string().default(''), notBuyers: z.string().default('') }),
  draft: z
    .strictObject({
      suggestion: IndustrySuggestion,
      company: CompanyCard,
      keywords: z.array(z.string()),
      // A draft stored before exclude keywords has none.
      excludeKeywords: z.array(z.string()).default([]),
    })
    .nullable(),
  // Absent from a draft written in a workspace before the wizard could create one.
  workspace: CreateWorkspaceInput.nullable().default(null),
  workspaceId: z.string().nullable().default(null),
});
type Stored = z.infer<typeof Stored>;

export interface OnboardingDraftKey {
  userId: string;
  ws: string;
}

export const onboardingDraftStorageKey = ({ userId, ws }: OnboardingDraftKey) => `${PREFIX}${userId}:${ws}`;

/**
 * The view to reopen. The research is a model call of the page that was lost, so it never comes
 * back: with a result the wizard opens on the profile, without one on the input it was sent from.
 */
function resumableView(view: OnboardingView, draft: ResultDraft | null): OnboardingView {
  if (view === 'name') return view;
  if (!draft) return 'what';
  return view === 'research' ? 'confirm' : view;
}

/** The wizard as it was left, or null when there is none (or storage is unavailable, corrupt or of another version). */
export function readOnboardingDraft(key: OnboardingDraftKey): OnboardingSnapshot | null {
  try {
    const raw = sessionStorage.getItem(onboardingDraftStorageKey(key));
    if (raw === null) return null;
    const parsed = Stored.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    const { view, input, draft, workspace, workspaceId } = parsed.data;
    return { view: resumableView(view, draft), input, draft, workspace, workspaceId };
  } catch {
    return null;
  }
}

/** Best effort: with storage disabled or full the wizard only lives in the page. */
export function writeOnboardingDraft(key: OnboardingDraftKey, { view, input, draft, workspace, workspaceId }: OnboardingSnapshot): void {
  const stored: Stored = {
    version: ONBOARDING_DRAFT_VERSION,
    view,
    input,
    draft,
    workspace,
    workspaceId,
  };
  try {
    sessionStorage.setItem(onboardingDraftStorageKey(key), JSON.stringify(stored));
  } catch {
    // Storage disabled or over quota; nothing else to fall back to.
  }
}

export function clearOnboardingDraft(key: OnboardingDraftKey): void {
  try {
    sessionStorage.removeItem(onboardingDraftStorageKey(key));
  } catch {
    // Storage disabled: there is nothing stored to remove.
  }
}
