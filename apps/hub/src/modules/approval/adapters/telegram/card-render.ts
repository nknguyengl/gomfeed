import type { SignButton } from '../chat/callback-codec.ts';
import type { ReplyNotice } from '../chat/reply-notice.ts';
import { cut, planAccountChoice, planCard, planRevoked, type ButtonSpec, type CardBody, type CardLead, type CardPlan, type CardRecipient } from '../chat/card-model.ts';

export { defaultAccount, type CardLead, type CardRecipient } from '../chat/card-model.ts';

/** Telegram's limit on a message text. */
export const MESSAGE_MAX = 4096;

/** A button that calls back into the bot, or one that opens a page. */
export type InlineButton = { text: string; callback_data: string } | { text: string; url: string };

/** A message to send or edit: HTML text, and the inline keyboard (none: the card has no buttons). */
export interface RenderedCard {
  text: string;
  keyboard: InlineButton[][] | null;
}

export interface RenderContext {
  /** `<web origin>/w/<ws>/leads/<id>`. */
  webUrl: string;
  /** Signs one button for the recipient's chat. */
  sign: SignButton;
}

/** `&`, `<`, `>` escaped for Telegram's HTML mode (quotes too, for attribute values). */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function bodyText(body: CardBody): string {
  const lines: string[] = [];
  const score = body.score === null ? '' : ` score ${body.score.toFixed(2)}`;
  lines.push(`<b>[${body.statusLabel}]</b>${score}`);
  lines.push(`${body.author !== null ? `<b>${escapeHtml(body.author)}</b> on ` : ''}${escapeHtml(body.platform)}`);
  if (body.excerpt !== null) lines.push(`<i>${escapeHtml(body.excerpt)}</i>`);
  if (body.draft !== null) lines.push('', escapeHtml(body.draftLabel), `<blockquote>${escapeHtml(body.draft)}</blockquote>`);
  if (body.holder !== null) lines.push(`Held by ${escapeHtml(body.holder)}`);
  if (body.note !== null) lines.push('', `<i>${escapeHtml(body.note)}</i>`);
  // Telegram refuses buttons with http:// URLs (localhost in development): those go in the text.
  if (!body.webUrl.startsWith('https://')) lines.push('', `Open on web: ${escapeHtml(body.webUrl)}`);
  return lines.join('\n');
}

function webButton(webUrl: string): InlineButton[][] {
  return webUrl.startsWith('https://') ? [[{ text: 'Open on web', url: webUrl }]] : [];
}

/** A card plan as a Telegram message: HTML text and an inline keyboard of signed buttons. */
export function renderPlan(plan: CardPlan, sign: SignButton): RenderedCard {
  const removed = '<i>This link was removed.</i>';
  if (plan.revoked) {
    return { text: fit(plan.body === null ? removed : `${bodyText(plan.body)}\n\n${removed}`), keyboard: null };
  }
  const body = plan.body!;
  const rows = plan.rows.map((row) => row.map((button: ButtonSpec): InlineButton => ({ text: button.label, callback_data: sign(button.action) })));
  const keyboard = [...rows, ...(plan.webLink ? webButton(body.webUrl) : [])];
  return { text: fit(bodyText(body)), keyboard: keyboard.length === 0 ? null : keyboard };
}

/** The card of `lead` for `recipient` (see `planCard`). */
export function renderCard(lead: CardLead, recipient: CardRecipient, context: RenderContext): RenderedCard {
  return renderPlan(planCard(lead, recipient, context.webUrl), context.sign);
}

/** The account list a member opens with "Other account…": one Approve button per account, and Back. */
export function renderAccountChoice(lead: CardLead, recipient: CardRecipient, context: RenderContext): RenderedCard {
  return renderPlan(planAccountChoice(lead, recipient, context.webUrl), context.sign);
}

/** What a card turns into once its member left or unlinked the chat: no buttons. */
export function renderRevoked(lead: CardLead | null, webUrl: string): RenderedCard {
  return renderPlan(planRevoked(lead, webUrl), () => '');
}

/** The prompt that asks for a new draft as a reply; the current draft is in `<pre>` to copy. */
export function renderEditPrompt(lead: CardLead): string {
  const draft = lead.draftText ?? '';
  const head = 'Reply to this message with the new draft.';
  // Room for the tags and the head; the rest is the draft, shortened until its escaped form fits.
  const room = MESSAGE_MAX - head.length - 32;
  let max = room;
  let quoted = escapeHtml(cut(draft, max, ' (truncated)'));
  while (quoted.length > room) {
    max = Math.floor(max * 0.8);
    quoted = escapeHtml(cut(draft, max, ' (truncated)'));
  }
  return `${head}\n\n<pre>${quoted}</pre>`;
}

/**
 * Escaping can make a text longer than Telegram allows when the draft is full of `&<>"`; the draft
 * quote is dropped then. Without it a card stays far below the limit (every other part is cut).
 */
function fit(text: string): string {
  if (text.length <= MESSAGE_MAX) return text;
  // Cutting HTML at an arbitrary point could break a tag; drop the draft quote instead.
  const withoutQuote = text.replace(/<blockquote>[\s\S]*<\/blockquote>/, '<i>(draft too long, open on web)</i>');
  return withoutQuote;
}

/** A reply notice: who replied where, the reply quoted, and links to it and to the lead. */
export function renderNotice(notice: ReplyNotice): RenderedCard {
  const target = notice.replyUrl ?? notice.postUrl;
  const lines = [
    `<b>New reply</b> on ${escapeHtml(notice.platform)}`,
    `<b>${escapeHtml(notice.author)}</b> replied to your comment:`,
    `<blockquote>${escapeHtml(notice.text)}</blockquote>`,
  ];
  // Telegram refuses buttons with http:// URLs (localhost in development): those go in the text.
  const buttons: InlineButton[] = [];
  for (const [label, url] of [notice.replyUrl === null ? ['Open post', target] : ['Open reply', target], ['Open lead', notice.leadUrl]] as const) {
    if (url.startsWith('https://')) buttons.push({ text: label, url });
    else lines.push(`${label}: ${escapeHtml(url)}`);
  }
  // Only a reply full of `&<>"` escapes past the limit; its quote is dropped then.
  let text = lines.join('\n');
  if (text.length > MESSAGE_MAX) text = text.replace(/<blockquote>[\s\S]*<\/blockquote>/, '<i>(reply too long, open it)</i>');
  return { text, keyboard: buttons.length === 0 ? null : [buttons] };
}
