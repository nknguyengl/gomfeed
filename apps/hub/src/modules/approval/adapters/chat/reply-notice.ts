import { cut } from './card-model.ts';

/** Characters of a reply a notice quotes; the rest is on the platform. */
export const NOTICE_TEXT_MAX = 500;

/** A reply someone left under one of the workspace's comments, as a chat notice shows it (no buttons that act). */
export interface ReplyNotice {
  platform: string;
  author: string;
  /** At most NOTICE_TEXT_MAX characters. */
  text: string;
  /** The reply itself; null when the page showed no link to it (the post is linked then). */
  replyUrl: string | null;
  postUrl: string;
  /** `<web origin>/w/<ws>/leads/<id>`. */
  leadUrl: string;
}

/** The notice of a stored reply: its text quoted up to NOTICE_TEXT_MAX characters. */
export function replyNotice(reply: ReplyNotice): ReplyNotice {
  return { ...reply, text: cut(reply.text, NOTICE_TEXT_MAX, '…') };
}
