// Decorator-free surface for the `hub` CLI (`hub eval leads`): it runs straight from source, so
// nothing reachable from here may import Nest.
export { CURRENT_PROMPTS, detectCall, isPromptVersion, loadPrompt, needsIndustry, type PromptIndustry, type PromptPost } from './app/lead-prompts.ts';
// For the system admin, who reviews the industries workspaces propose. Also `lead_settings`: which workspaces an industry's sources reach.
export { industries, leadSettings } from './schema.ts';
export { evalMetrics, type EvalMetrics } from './domain/eval-metrics.ts';
export type { NotLeadExample } from './domain/prompt-template.ts';
export { rewriteKeywords } from './app/keyword-rewriter.ts';
export { draftIndustry, IndustryDraftFile, type DraftResult, type IndustryDraft } from './app/industry-drafter.ts';
export { industryNameKey } from './app/industry-catalog.ts';
