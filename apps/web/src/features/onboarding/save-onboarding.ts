import { type CompanyCard, type IndustryId, type IndustryProfile, isExcludeKeyword, type LeadSettings, type LeadSettingsInput, type ServiceProfile } from '@gomfeed/contracts';

import type { HubFetcher } from '@/data/hub/fetcher';
import { checkDraftedIndustry, createIndustry } from '@/data/hub/industries';
import { listSources } from '@/data/hub/sources';
import { getLeadSettings, saveLeadSettings } from '@/data/hub/topics';

import type { NewWorkspace } from './onboarding-draft-storage';

/** What the member confirmed on the result: each part as edited. */
export interface OnboardingDraft {
  /** A catalog industry to use, or a new profile to propose. */
  industry: { kind: 'match'; id: IndustryId } | { kind: 'proposal'; profile: IndustryProfile };
  keywords: string[];
  excludeKeywords: string[];
  company: CompanyCard;
  /** The link the suggestion read, as the hub normalized it; null when it read none. */
  siteUrl: string | null;
}

/** What was already done, so a retry after a failure does not create anything twice. */
export interface SaveProgress {
  /** The workspace the save created; set once it exists. */
  workspaceId: string | null;
  /** The industry made from the proposal; set once it exists. */
  industryId: IndustryId | null;
  /** The settings as the hub left them when it made the industry: its sources replaced the earlier ones, and the rules naming those went. */
  settings: LeadSettings | null;
  /** The workspace's sources before the settings first saved: the ones after it, not in here, came from the suggestion. */
  sourcesBefore: string[] | null;
}

export const NO_PROGRESS: SaveProgress = { workspaceId: null, industryId: null, settings: null, sourcesBefore: null };

export type SaveStep = 'workspace' | 'industry' | 'settings' | 'sources';

/** Creates the workspace (better-auth, provisioned by the hub's hook) and answers its id. */
export type CreateWorkspace = (workspace: NewWorkspace) => Promise<string>;

/**
 * Where the wizard saves: the workspace it runs in, with its settings as they are; or a new
 * workspace, created as the save's first step.
 */
export type SaveTarget = { kind: 'workspace'; ws: string; current: LeadSettings } | { kind: 'new'; workspace: NewWorkspace; create: CreateWorkspace };

/**
 * What a save left: the workspace it saved to, and the ids of the sources the save added from the
 * suggestion, for the first run. None when the industry has a catalog: the system serves it.
 */
export interface SaveResult {
  ws: string;
  sourceIds: string[];
}

/** A save that stopped at `step`; `progress` is what got done before it, for the retry. */
export class SaveOnboardingError extends Error {
  readonly step: SaveStep;
  readonly progress: SaveProgress;

  constructor(step: SaveStep, progress: SaveProgress, cause: unknown) {
    super(`Onboarding stopped at ${step}`, { cause });
    this.name = 'SaveOnboardingError';
    this.step = step;
    this.progress = progress;
  }
}

/**
 * The profile the drafter writes with: the card's services and served area (the member confirmed
 * them), its business in the notes. A tone or notes the workspace already wrote stay.
 */
export function serviceProfileOf(company: CompanyCard, current: ServiceProfile): ServiceProfile {
  const notes = [
    company.name && `Doanh nghiệp: ${company.name}.`,
    company.summary,
    company.customers.length > 0 && `Khách hàng: ${company.customers.join(', ')}.`,
  ]
    .filter((part): part is string => Boolean(part))
    .join(' ')
    .slice(0, 2000);
  return {
    services: company.services.length > 0 ? company.services : current.services,
    area: company.area.trim().slice(0, 120) || current.area,
    tone: current.tone,
    notes: current.notes.trim() ? current.notes : notes,
  };
}

/** The settings to save: the confirmed industry, keywords, exclude keywords, profile and link; the rest as they are. */
export function settingsInputOf(draft: OnboardingDraft, industryId: IndustryId, current: LeadSettings): LeadSettingsInput {
  return {
    industryId,
    keywords: [...new Set(draft.keywords)],
    excludeKeywords: [...new Set(draft.excludeKeywords.filter(isExcludeKeyword))],
    minScore: current.minScore,
    staleAfterHours: current.staleAfterHours,
    serviceProfile: serviceProfileOf(draft.company, current.serviceProfile),
    assignmentRules: current.assignmentRules,
    siteUrl: draft.siteUrl,
  };
}

/**
 * Saves the wizard in order: the workspace (for a new one), the new industry (when it is a
 * proposal), then the lead settings. While the industry has no catalog the hub adds the suggested
 * sources as the workspace's own as it saves them, so the wizard makes none: it tells them from the
 * sources the workspace had before. A retry skips what exists and saves the settings again, with
 * the member's latest edits. Answers the workspace and the ids of the added sources, for the first
 * run; throws `SaveOnboardingError` with what got done.
 */
export async function saveOnboarding(fetcher: HubFetcher, target: SaveTarget, draft: OnboardingDraft, from: SaveProgress = NO_PROGRESS): Promise<SaveResult> {
  const progress: SaveProgress = { ...from };
  let ws = target.kind === 'workspace' ? target.ws : progress.workspaceId;
  if (!ws && target.kind === 'new') {
    // A drafted industry the hub no longer holds (it keeps one for 30 minutes, in memory) could not
    // be saved: fail before the workspace exists, so leaving then leaves none.
    if (draft.industry.kind === 'proposal') {
      try {
        await checkDraftedIndustry(fetcher, draft.industry.profile);
      } catch (error) {
        throw new SaveOnboardingError('industry', progress, error);
      }
    }
    try {
      ws = await target.create(target.workspace);
      progress.workspaceId = ws;
    } catch (error) {
      throw new SaveOnboardingError('workspace', progress, error);
    }
  }
  // No cause to tell: the step's own sentence says what did not happen.
  if (!ws) throw new SaveOnboardingError('workspace', progress, undefined);
  let industryId = draft.industry.kind === 'match' ? draft.industry.id : progress.industryId;
  if (!industryId && draft.industry.kind === 'proposal') {
    try {
      const created = await createIndustry(fetcher, ws, draft.industry.profile);
      industryId = created.industryId;
      progress.industryId = industryId;
      progress.settings = created;
    } catch (error) {
      throw new SaveOnboardingError('industry', progress, error);
    }
  }
  if (!industryId) throw new SaveOnboardingError('industry', progress, undefined);
  // Saved on every try: the member may have changed the keywords or the card since the last one.
  try {
    progress.sourcesBefore ??= (await listSources(fetcher, ws)).items.map((source) => source.id);
    // A new workspace's settings are the hub's defaults: read once it exists.
    const current = progress.settings ?? (target.kind === 'workspace' ? target.current : await getLeadSettings(fetcher, ws));
    await saveLeadSettings(fetcher, ws, settingsInputOf(draft, industryId, current));
  } catch (error) {
    throw new SaveOnboardingError('settings', progress, error);
  }
  try {
    const before = new Set(progress.sourcesBefore);
    const added = (await listSources(fetcher, ws)).items.filter((source) => !before.has(source.id));
    return { ws, sourceIds: added.map((source) => source.id) };
  } catch (error) {
    throw new SaveOnboardingError('sources', progress, error);
  }
}
