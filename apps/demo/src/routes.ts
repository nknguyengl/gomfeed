import { NAV_GROUPS } from '@/components/app/nav-config';

import { DEMO_WORKSPACE_ID } from './data/ids';

/** Where the demo is served; `basePath` in next.config.ts puts it before every link of the app. */
export const BASE_PATH = '/demo';

/** The sample workspace's first screen. */
export const DEMO_HOME = `/w/${DEMO_WORKSPACE_ID}`;

/** The screens the demo runs, as paths below the workspace. */
const SCREENS: readonly string[] = ['', 'leads', 'sources'];

/**
 * The app's other workspace pages the four screens lead to. Each is exported as a page that says it
 * comes with the installed app, for a visitor who gets there without a click the page can answer.
 */
export const APP_ONLY_SEGMENTS: readonly string[] = [
  ...NAV_GROUPS.flatMap((group) => group.items.map((item) => item.segment)).filter((segment) => !SCREENS.includes(segment)),
  'settings',
  'onboarding',
  'agents/enroll',
];

const DEMO_PATH = new RegExp(`^(?:${DEMO_HOME}(?:/(?:leads(?:/[^/]+)?|sources))?)?/?$`);

/** Whether an app path (without `BASE_PATH`) is a screen of the demo. */
export const isDemoScreen = (path: string): boolean => DEMO_PATH.test(path);
