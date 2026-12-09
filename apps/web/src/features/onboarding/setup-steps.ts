import { hubQueryFromUrl } from '@/lib/data-table-hub-query';
import { ITEMS_TABLE } from '@/lib/search-params';

/** The five steps of the setup frame, in order; each is named and described under `onboarding.setup.steps`. */
export const SETUP_STEPS = ['workspace', 'business', 'profile', 'sources', 'firstRun'] as const;

export type SetupStep = (typeof SETUP_STEPS)[number];

/** The views of the onboarding screen and the run screen, each under one step of the frame. */
export type SetupView = 'name' | 'what' | 'research' | 'confirm' | 'sources' | 'run';

const STEP_OF: Record<SetupView, SetupStep> = {
  name: 'workspace',
  what: 'business',
  research: 'business',
  confirm: 'profile',
  sources: 'sources',
  run: 'firstRun',
};

/** The 0-based index in `SETUP_STEPS` of the step a view belongs to. */
export const stepIndexOf = (view: SetupView): number => SETUP_STEPS.indexOf(STEP_OF[view]);

/** The newest posts the workspace holds, whatever their match: what the first run read while classification catches up. */
export const RECENT_ITEMS = hubQueryFromUrl({}, ITEMS_TABLE);
