// Public surface of the outreach module for the composition root and the approval module.
export { OutreachModule } from './outreach-module.ts';
export type { OutreachOptions } from './app/outreach-clock.ts';
export { WriteBudget, type ManualPost, type Reservation, type ReserveRequest } from './app/write-budget.ts';
export { OutreachSettingsStore } from './app/outreach-settings.ts';
export { autoPostSkips, outreachAutoAccounts, outreachSettings } from './schema.ts';
