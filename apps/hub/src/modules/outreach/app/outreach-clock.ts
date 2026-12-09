/** Test seams of outreach: the clock budgets are planned on (default: the system clock). */
export interface OutreachOptions {
  now?: () => Date;
}

/** The clock budgets, slots and months are computed on. */
export const OUTREACH_CLOCK = Symbol('OUTREACH_CLOCK');
export type OutreachClock = () => Date;
