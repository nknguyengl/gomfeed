import type { Lead, McpLead, McpLeadList } from '@gomfeed/contracts';

const EXCERPT_MAX = 300;

function excerptOf(text: string): string {
  const chars = Array.from(text.trim());
  return chars.length <= EXCERPT_MAX ? chars.join('') : `${chars.slice(0, EXCERPT_MAX).join('').trimEnd()}…`;
}

const headOf = (lead: Lead, webUrl: string) => ({
  id: lead.id,
  version: lead.version,
  status: lead.status,
  score: lead.score,
  channel: lead.item.channel,
  detectedAt: lead.detectedAt,
  webUrl,
});

export const listedLead = (lead: Lead, webUrl: string): McpLeadList['items'][number] => ({ ...headOf(lead, webUrl), excerpt: excerptOf(lead.item.text) });

/** `me`: the member the key acts for. Other members are not named to an assistant. */
export const fullLead = (lead: Lead, webUrl: string, me: string): McpLead => ({
  ...headOf(lead, webUrl),
  scoreReason: lead.scoreReason,
  post: { url: lead.item.url, author: lead.item.author, text: lead.item.text, postedAt: lead.item.postedAt },
  heldBy: lead.assignee === null ? null : lead.assignee === me ? 'me' : 'someone_else',
  draft: lead.draft ? { text: lead.draft.text, needsReview: lead.draft.needsReview } : null,
});
