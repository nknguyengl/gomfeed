// Public surface of the agents module for the composition root and the modules built on agents.
export { AgentsModule } from './agents-module.ts';
export {
  AgentHooks,
  type AccountAssignment,
  type AgentHookHandlers,
  type CancelledJob,
  type FinishedJob,
  type JobRef,
  type WriteAdmission,
} from './app/agent-hooks.ts';
export { AgentJobsService, type EnqueueJob } from './app/agent-jobs.ts';
export { AgentRegistry } from './app/agent-registry.ts';
export { AgentRests, isResting } from './app/agent-rests.ts';
export { REST_AFTER_ACCOUNTS, REST_WINDOW_MINUTES, restExcusesDelay, restOpensAt } from './domain/agent-rules.ts';
export { AgentReaper, type ReapSummary } from './app/agent-reaper.ts';
export { sqlStateOf, UNIQUE_VIOLATION } from './app/sql-errors.ts';
export { agentJobs, agentProfiles, agentRests, agents, artifacts } from './schema.ts';
