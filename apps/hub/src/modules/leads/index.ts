// Public surface of the leads module for the composition root.
export { LeadsModule } from './leads-module.ts';
export { LeadStore, type LeadDecisionWrite, type LeadForDecision } from './app/lead-store.ts';
export type { LeadEventInput } from './app/lead-records.ts';
export { LEAD_BATCH, LEAD_MAX_ATTEMPTS, LeadPipeline, type MaintainSummary, type PipelineSummary, type StepSummary } from './app/lead-pipeline.ts';
// For outreach, which moves leads along their post jobs in the caller's transaction.
export { recordLeadEvent, updateLead, type LeadChanges, type LeadRow } from './app/lead-records.ts';
export { canTransition } from './domain/lead-state.ts';
export { postStateOf, type PostFacts } from './domain/post-state.ts';
export { leads } from './schema.ts';
// For classify, which flags the posts that may be leads of the workspace's industry.
export { screeningIndustry } from './app/industry-catalog.ts';
// The page reader of industry suggestions from a link, registered by the root with its test seam.
export { SiteReadingModule, type SiteReadingOptions } from './site-reading-module.ts';
export { SITE_READER, type SiteReader, type SiteReadResult } from './app/site-reader.ts';
// For discovery, which judges a public group's sample posts with the lead detect prompt.
export { CURRENT_PROMPTS, detectCall } from './app/lead-prompts.ts';
