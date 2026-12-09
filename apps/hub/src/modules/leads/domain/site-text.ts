// The link a member gives for an industry suggestion, and the page text read from it: which links
// the hub accepts, how a fanpage link is recognized, which pages of a site are read, and how their
// markdown becomes the text the model gets. No I/O: the reading happens in the adapters.
import { SITE_URL_MAX } from '@gomfeed/contracts';

/** Characters of clean page text below which a website is not worth a model call. */
export const SITE_MIN_CHARS = 300;
/** A fanpage gives only its name and short intro (`og:title`, `og:description`). */
export const PAGE_MIN_CHARS = 60;
/** Characters of page text the model gets at most; the home page keeps the largest share. */
export const SITE_MAX_CHARS = 12_000;
/** Pages of a site read besides the home page. */
export const SITE_SUBPAGES = 3;

/** A link the hub will read: a website (through the page reader) or a fanpage (its link preview). */
export type SiteTarget = { kind: 'website'; url: string } | { kind: 'facebook_page'; url: string };

const FACEBOOK_HOSTS = new Set(['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com', 'mbasic.facebook.com', 'fb.com', 'www.fb.com']);

/** First path segments of facebook.com that are not a page. */
const FACEBOOK_RESERVED = new Set([
  'groups', 'events', 'watch', 'marketplace', 'gaming', 'share', 'sharer', 'sharer.php', 'login', 'login.php', 'photo', 'photo.php',
  'photos', 'videos', 'reel', 'reels', 'stories', 'story.php', 'permalink.php', 'hashtag', 'search', 'help', 'policies', 'privacy',
  'settings', 'notifications', 'messages', 'friends', 'pages', 'home.php', 'dialog', 'plugins', 'l.php', 'business', 'ads', 'legal',
]);

/** A page's username: letters, digits and dots (Facebook's own rule), at least 3 characters. */
const PAGE_NAME = /^[A-Za-z0-9.]{3,100}$/;

/** Hosts that only make sense inside a private network. */
const PRIVATE_SUFFIX = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain)$/i;

/** True when the host is an IPv4 or IPv6 literal (URL keeps IPv6 in brackets, and turns `0x7f.1` into an IPv4). */
const isIpLiteral = (host: string): boolean => host.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);

/**
 * The link the hub will read, or null when it refuses it: anything but a public http(s) web
 * address (credentials, an IP, `localhost`, a host without a dot), or a Facebook link that is not
 * a page. A fanpage link is rebuilt from its checked name or id, never passed on as typed.
 */
export function checkSiteUrl(input: string): SiteTarget | null {
  const typed = input.trim();
  if (typed.length === 0 || typed.length > SITE_URL_MAX || /\s/.test(typed)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : `https://${typed}`;
  if (!URL.canParse(withScheme)) return null;
  const url = new URL(withScheme);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (isIpLiteral(host) || !host.includes('.') || PRIVATE_SUFFIX.test(host)) return null;
  if (FACEBOOK_HOSTS.has(host)) return facebookPage(url);
  url.hash = '';
  return { kind: 'website', url: url.toString() };
}

function facebookPage(url: URL): SiteTarget | null {
  let segments: string[];
  try {
    segments = url.pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  } catch {
    return null;
  }
  const first = segments[0];
  if (first === undefined) return null;
  if (first === 'profile.php') {
    const id = url.searchParams.get('id') ?? '';
    return /^\d{5,20}$/.test(id) ? { kind: 'facebook_page', url: `https://www.facebook.com/profile.php?id=${id}` } : null;
  }
  // `facebook.com/p/<Name>-<id>/`: a page without a username.
  if (first === 'p') {
    const id = /-(\d{5,20})$/.exec(segments[1] ?? '')?.[1];
    return id ? { kind: 'facebook_page', url: `https://www.facebook.com/profile.php?id=${id}` } : null;
  }
  if (FACEBOOK_RESERVED.has(first.toLowerCase()) || !PAGE_NAME.test(first)) return null;
  return { kind: 'facebook_page', url: `https://www.facebook.com/${first}` };
}

/** Which kind of page a link of the home page is, by its path. */
const SUBPAGE_GROUPS: readonly { label: string; path: RegExp }[] = [
  { label: 'Giới thiệu', path: /(gioi-thieu|about|ve-chung-toi)/ },
  { label: 'Dịch vụ', path: /(dich-vu|services)/ },
  { label: 'Bảng giá', path: /(bang-gia|pricing)/ },
  { label: 'Sản phẩm', path: /(san-pham|products)/ },
  { label: 'Liên hệ', path: /(lien-he|contact)/ },
];

/** Files, posts and shop pages say little about what the business does. */
const SKIP_PATH = /\.(pdf|jpe?g|png|gif|webp|svg|zip|rar|docx?|xlsx?|mp4)$|\/(blog|tin-tuc|news|tag|category|cart|gio-hang|checkout|thanh-toan|wp-content|wp-admin|feed)(\/|$)/i;

const sameSite = (a: string, b: string): boolean => a.replace(/^www\./, '') === b.replace(/^www\./, '');

/** Up to `SITE_SUBPAGES` pages of the same site, one of each kind, in the order of `SUBPAGE_GROUPS`. */
export function pickSubpages(home: string, links: readonly string[]): { label: string; url: string }[] {
  const homeUrl = new URL(home);
  const candidates = links.flatMap((link) => {
    if (!URL.canParse(link)) return [];
    const url = new URL(link);
    if (!/^https?:$/.test(url.protocol) || !sameSite(url.hostname, homeUrl.hostname) || url.search !== '') return [];
    let path: string;
    try {
      path = decodeURIComponent(url.pathname).toLowerCase();
    } catch {
      return [];
    }
    if (path === '/' || path === homeUrl.pathname.toLowerCase() || SKIP_PATH.test(path)) return [];
    url.hash = '';
    return [{ url: url.toString(), path }];
  });
  const picked: { label: string; url: string }[] = [];
  for (const group of SUBPAGE_GROUPS) {
    if (picked.length >= SITE_SUBPAGES) break;
    const hit = candidates.find((c) => group.path.test(c.path) && !picked.some((p) => p.url === c.url));
    if (hit) picked.push({ label: group.label, url: hit.url });
  }
  return picked;
}

/**
 * Page markdown as plain lines: images, link targets, bare URLs and markup go (most of a page's
 * markdown is image and link URLs), and blank or one-character lines are dropped.
 */
export function cleanMarkdown(markdown: string): string[] {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s*(#{1,6}|[-*+>]|\d+\.)\s+/, '')
        .replace(/[*_`|\\]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((line) => line.length > 1 && !/^[-=:\s]+$/.test(line));
}

/** One page as read: its label (`Trang chủ`, `Giới thiệu`…), what its metadata says, and its markdown. */
export interface PageText {
  label: string;
  title?: string | undefined;
  description?: string | undefined;
  siteName?: string | undefined;
  markdown: string;
}

/**
 * The text the model gets: each page under its label, the home page's title and description
 * first; a line already given by an earlier page is dropped (menus, footers). Over `max`, every
 * other page keeps up to an equal share of half of it and the home page the rest.
 */
export function mergePages(pages: readonly PageText[], max: number = SITE_MAX_CHARS): string {
  const seen = new Set<string>();
  const bodies = pages.map((page, i) => {
    const head = i === 0 ? [page.siteName, page.title, page.description].filter((v): v is string => !!v?.trim()).map((v) => v.replace(/\s+/g, ' ').trim()) : [];
    const lines = [...head, ...cleanMarkdown(page.markdown)].filter((line) => {
      const key = line.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return `[${page.label}]\n${lines.join('\n')}`;
  });
  const total = bodies.reduce((n, b) => n + b.length + 2, 0);
  if (total <= max) return bodies.join('\n\n').trim();
  const [home = '', ...rest] = bodies;
  const share = rest.length === 0 ? 0 : Math.floor(max / 2 / rest.length);
  const others = rest.map((b) => b.slice(0, share).trimEnd());
  const homeBudget = max - others.reduce((n, b) => n + b.length + 2, 0);
  return [home.slice(0, homeBudget).trimEnd(), ...others].join('\n\n').trim();
}

/** Characters that count as text: letters and digits of any script (a page of only symbols has none). */
export const textChars = (text: string): number => text.replace(/^\[[^\]\n]*\]$/gm, '').replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim().length;

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** HTML entities (`&#x1ead;`, `&#7853;`, `&amp;`) as characters; an unknown one stays as is. */
export function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** `og:title` and `og:description` of a page's `<head>`, decoded. */
export function openGraph(head: string): { title: string | null; description: string | null } {
  const meta = (property: string): string | null => {
    for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
      const prop = /\b(?:property|name)\s*=\s*"([^"]*)"/i.exec(tag)?.[1];
      if (prop?.toLowerCase() !== property) continue;
      const content = /\bcontent\s*=\s*"([^"]*)"/i.exec(tag)?.[1];
      if (content !== undefined) return decodeHtmlEntities(content).replace(/\s+/g, ' ').trim() || null;
    }
    return null;
  };
  return { title: meta('og:title'), description: meta('og:description') };
}
