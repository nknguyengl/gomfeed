/** What the business field holds: a link to read, or words to analyze. */
export type DetectedInput = { kind: 'site' | 'fanpage'; url: string; host: string } | { kind: 'text' };

const FANPAGE = /^(https?:\/\/)?([a-z0-9-]+\.)*(facebook\.com|fb\.com)(\/|$)/i;
const LINK = /^(https?:\/\/)?[^\s/?#]+\.[a-z]{2,}(:\d+)?([/?#]\S*)?$/i;

/**
 * Reads the field the way a person means it: a link or a bare domain on its own is read as a site
 * (a Facebook one as a fanpage); anything with a space in it, even one holding a link, is a description.
 */
export function detectInput(raw: string): DetectedInput {
  const text = raw.trim();
  if (!text || /\s/.test(text) || !LINK.test(text)) return { kind: 'text' };
  const bare = text.replace(/^https?:\/\//i, '').replace(/^www\./i, '');
  if (FANPAGE.test(text)) return { kind: 'fanpage', url: text, host: bare.replace(/[?#].*$/, '').replace(/\/$/, '') };
  return { kind: 'site', url: text, host: bare.replace(/[/?#:].*$/, '') };
}
