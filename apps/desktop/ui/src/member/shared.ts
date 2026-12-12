import type { TrayState } from '../lib/bridge';
import type { Tone } from '../steps';

/** A card of the member window, as the server window draws them. */
export const CARD = 'rounded-xl bg-card ring-1 ring-border ring-inset';

/** The colour of each tray state, in the sidebar and on the status tab. */
export const TRAY_TONES: Record<TrayState, Tone> = {
  running: 'ok',
  paused: 'off',
  needNetworkLogin: 'warn',
  needGomfeedLogin: 'err',
  needsUpdate: 'warn',
  notInstalled: 'err',
  unknown: 'off',
};
