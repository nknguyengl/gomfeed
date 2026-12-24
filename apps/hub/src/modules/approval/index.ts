// Public surface of the approval module for the composition root.
export { ApprovalModule } from './approval-module.ts';
export type { TelegramOptions } from './adapters/telegram/telegram-bots.ts';
export type { DiscordOptions } from './adapters/discord/discord-bots.ts';
export type { ZaloOptions } from './adapters/zalo/zalo-bots.ts';
// For the MCP endpoint, where an assistant edits drafts and marks leads through the same checks.
export { LeadApproval, type ApprovalActor } from './app/lead-approval.ts';
