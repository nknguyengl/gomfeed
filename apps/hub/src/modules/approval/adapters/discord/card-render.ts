import {
  ButtonStyle,
  ComponentType,
  MessageFlags,
  type APIActionRowComponent,
  type APIButtonComponent,
  type APIEmbed,
} from 'discord-api-types/v10';
import type { SignButton } from '../chat/callback-codec.ts';
import type { ReplyNotice } from '../chat/reply-notice.ts';
import { cut, type ButtonSpec, type CardBody, type CardPlan } from '../chat/card-model.ts';

/** Discord's limits on a message's embed and components. */
export const EMBED_TITLE_MAX = 256;
export const EMBED_DESCRIPTION_MAX = 4096;
export const EMBED_FOOTER_MAX = 2048;
export const EMBED_TOTAL_MAX = 6000;
export const ROWS_MAX = 5;
export const BUTTONS_PER_ROW_MAX = 5;
export const BUTTON_LABEL_MAX = 80;
export const CUSTOM_ID_MAX = 100;
export const MESSAGE_CONTENT_MAX = 2000;
/** Approve buttons of the account list per row, so six accounts take two rows. */
const ACCOUNTS_PER_ROW = 3;
/** Footer notes are short; this keeps the embed far below its total limit. */
const FOOTER_MAX = 1000;
/** At most `max` characters in all, the ellipsis included (Discord counts the whole field). */
const within = (text: string, max: number) => cut(text, max - 1, '…');
/** Mentions in a lead's text never ping anyone. */
export const NO_MENTIONS = { parse: [] as [] };

export type DiscordButtonRow = APIActionRowComponent<APIButtonComponent>;

/** A message to send or edit: one embed, and its button rows (none: the card has no buttons). */
export interface DiscordMessage {
  embeds: APIEmbed[];
  components: DiscordButtonRow[];
  allowed_mentions: typeof NO_MENTIONS;
}

/** A reply only the member sees. */
export interface EphemeralReply {
  content: string;
  flags: MessageFlags.Ephemeral;
  allowed_mentions: typeof NO_MENTIONS;
}

export function ephemeral(content: string): EphemeralReply {
  return { content: within(content, MESSAGE_CONTENT_MAX), flags: MessageFlags.Ephemeral, allowed_mentions: NO_MENTIONS };
}

/** Discord markdown in text from outside (posts, drafts, names) shown as typed, not formatted. */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\*_~`|>#[\]()<-]/g, (char) => `\\${char}`);
}

const STYLE_OF: Record<ButtonSpec['action']['action'], ButtonStyle.Success | ButtonStyle.Danger | ButtonStyle.Secondary> = {
  approve: ButtonStyle.Success,
  skip: ButtonStyle.Danger,
  edit: ButtonStyle.Secondary,
  accounts: ButtonStyle.Secondary,
  back: ButtonStyle.Secondary,
};

function titleOf(body: CardBody): string {
  const score = body.score === null ? '' : ` · score ${body.score.toFixed(2)}`;
  return within(`[${body.statusLabel}] ${body.platform}${score}`, EMBED_TITLE_MAX);
}

function descriptionOf(body: CardBody, draft: string | null): string {
  const lines: string[] = [];
  if (body.author !== null) lines.push(`**${escapeMarkdown(body.author)}**`);
  if (body.excerpt !== null) lines.push(escapeMarkdown(body.excerpt));
  if (draft !== null) lines.push('', '**Draft:**', escapeMarkdown(draft));
  if (body.holder !== null) lines.push('', `Held by ${escapeMarkdown(body.holder)}`);
  return lines.join('\n');
}

/**
 * The embed of a card. Escaping can make a draft longer than the description allows; the draft is
 * shortened until it fits (every other part is cut far below the limits already).
 */
function embedOf(body: CardBody, revoked: boolean): APIEmbed {
  let draft = body.draft;
  let description = descriptionOf(body, draft);
  let max = draft === null ? 0 : Array.from(draft).length;
  while (description.length > EMBED_DESCRIPTION_MAX && draft !== null) {
    max = Math.floor(max * 0.8);
    draft = cut(body.draft ?? '', max, ' (truncated, open on web)');
    description = descriptionOf(body, draft);
  }
  const note = revoked ? 'This link was removed.' : body.note;
  return {
    title: titleOf(body),
    ...(description === '' ? {} : { description }),
    url: body.webUrl,
    ...(note === null ? {} : { footer: { text: within(note, FOOTER_MAX) } }),
  };
}

/** The rows of a plan within Discord's 5×5; the account list (many one-button rows) is packed by three. */
function packRows(rows: ButtonSpec[][], room: number): ButtonSpec[][] {
  if (rows.length <= room) return rows.map((row) => row.slice(0, BUTTONS_PER_ROW_MAX));
  const last = rows[rows.length - 1]!;
  const rest = rows.slice(0, -1).flat();
  const packed: ButtonSpec[][] = [];
  for (let i = 0; i < rest.length; i += ACCOUNTS_PER_ROW) packed.push(rest.slice(i, i + ACCOUNTS_PER_ROW));
  return [...packed.slice(0, room - 1), last.slice(0, BUTTONS_PER_ROW_MAX)];
}

function row(components: APIButtonComponent[]): DiscordButtonRow {
  return { type: ComponentType.ActionRow, components };
}

/** A card plan as a Discord message: one embed, and rows of signed buttons and the web link. */
export function renderPlan(plan: CardPlan, sign: SignButton): DiscordMessage {
  if (plan.revoked) {
    const embed: APIEmbed = plan.body === null ? { description: 'This link was removed.' } : embedOf(plan.body, true);
    return { embeds: [embed], components: [], allowed_mentions: NO_MENTIONS };
  }
  const body = plan.body!;
  const web = plan.webLink && plan.rows.length > 0;
  const rows = packRows(plan.rows, web ? ROWS_MAX - 1 : ROWS_MAX).map((buttons) =>
    row(
      buttons.map(
        (button): APIButtonComponent => ({
          type: ComponentType.Button,
          style: STYLE_OF[button.action.action],
          label: within(button.label, BUTTON_LABEL_MAX),
          custom_id: sign(button.action),
        }),
      ),
    ),
  );
  if (web) rows.push(row([{ type: ComponentType.Button, style: ButtonStyle.Link, label: 'Open on web', url: body.webUrl }]));
  return { embeds: [embedOf(body, false)], components: rows, allowed_mentions: NO_MENTIONS };
}

/** Characters of an embed Discord counts towards its 6000 total. */
export function embedLength(embed: APIEmbed): number {
  return (embed.title?.length ?? 0) + (embed.description?.length ?? 0) + (embed.footer?.text.length ?? 0);
}

/** A reply notice: who replied where, the reply quoted, and links to it and to the lead. */
export function renderNotice(notice: ReplyNotice): DiscordMessage {
  const target = notice.replyUrl ?? notice.postUrl;
  return {
    embeds: [
      {
        title: within(`New reply on ${notice.platform}`, EMBED_TITLE_MAX),
        description: within(`**${escapeMarkdown(notice.author)}** replied to your comment:\n>>> ${escapeMarkdown(notice.text)}`, EMBED_DESCRIPTION_MAX),
        url: target,
      },
    ],
    components: [
      row([
        { type: ComponentType.Button, style: ButtonStyle.Link, label: notice.replyUrl === null ? 'Open post' : 'Open reply', url: target },
        { type: ComponentType.Button, style: ButtonStyle.Link, label: 'Open lead', url: notice.leadUrl },
      ]),
    ],
    allowed_mentions: NO_MENTIONS,
  };
}
