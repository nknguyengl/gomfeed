// instagram explore-feed [--limit N] [--details N]
// Posts of the logged-in account's Explore grid with a stable shortcode id and url. Grid captions come from the
// thumbnail alt text; up to --details posts are opened to read the real caption, author and time.
// Read-only: no like/follow/comment.
import { ArgumentError, AuthRequiredError, CommandExecutionError, EmptyFeedError } from './errors.js';
import { cli, Strategy } from './registry.js';
import { requireLimit, unwrap } from './feed-plugin-helpers.js';

const MAX_LIMIT = 50;
const MAX_DETAILS = 20;
const MAX_ROUNDS = 10;
// Stay well inside the time the agent gives a command; stop scrolling/opening posts before that and return what was read.
const BUDGET_MS = 45_000;

/** Instagram's generated alt text ("Photo by X on May 1, 2026. May be an image of …") is not a caption. */
function isGeneratedAlt(alt) {
  const t = String(alt || '').trim();
  return !t || /^(Photo|Video|Ảnh) (by|shared by|của|do) .{1,80} (on|vào) /i.test(t) || /^(May be|Có thể là) /i.test(t);
}

/** Grid link href ("/p/<code>/", "/<user>/reel/<code>/") → { id, url } or null. */
function shortcodeOf(href) {
  const m = String(href || '').match(/\/(p|reel)\/([A-Za-z0-9_-]{5,})/);
  return m ? { id: m[2], url: 'https://www.instagram.com/' + m[1] + '/' + m[2] + '/' } : null;
}

/** Detail page meta → { author, text }. og:title is '<Name> on Instagram: "<caption>"', og:description '… - <user> on <date>: "…"'. */
function parseDetailMeta(ogTitle, ogDescription) {
  const caption = (String(ogTitle || '').match(/on Instagram: "([\s\S]*)"\s*$/) || [])[1];
  const author = (String(ogDescription || '').match(/ - ([\w.]+) on [^:]+:/) || [])[1];
  return { author: author || null, text: caption ? caption.trim() : null };
}

const gridScript = `(() => {
  const shortcodeOf = ${shortcodeOf.toString()};
  if (/^\\/accounts\\/login/.test(location.pathname)) return { status: 'auth', rows: [] };
  const rows = [];
  for (const a of document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')) {
    const sc = shortcodeOf(a.getAttribute('href'));
    if (!sc) continue;
    const img = a.querySelector('img[alt]');
    rows.push({ ...sc, alt: img ? img.getAttribute('alt') : '' });
  }
  return { status: rows.length ? 'ok' : 'empty', rows };
})()`;

const scrollForMore = `(async () => {
  window.scrollTo(0, document.body.scrollHeight);
  await new Promise((r) => setTimeout(r, 1500));
  return document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]').length;
})()`;

/** On a post page: waits (max ~8s) for the timestamp, then reads meta tags. */
const detailScript = `(async () => {
  for (let i = 0; i < 16 && !document.querySelector('time[datetime]'); i++) await new Promise((r) => setTimeout(r, 500));
  if (/^\\/accounts\\/login/.test(location.pathname)) return { status: 'auth' };
  const meta = (k) => (document.querySelector('meta[property="' + k + '"]') || {}).content || '';
  const t = document.querySelector('time[datetime]');
  return { status: 'ok', ogTitle: meta('og:title'), ogDescription: meta('og:description'), datetime: t ? t.getAttribute('datetime') : null };
})()`;

function requireDetails(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > MAX_DETAILS) throw new ArgumentError(`--details must be an integer between 0 and ${MAX_DETAILS}`);
  return n;
}

async function exploreFeed(page, kwargs) {
  const limit = requireLimit(kwargs.limit ?? 24, MAX_LIMIT);
  const details = requireDetails(kwargs.details ?? 10);
  const deadline = Date.now() + BUDGET_MS;
  try {
    await page.goto('https://www.instagram.com/explore/', { settleMs: 4000 });
  } catch (err) {
    throw new CommandExecutionError(`Failed to open Instagram explore: ${err instanceof Error ? err.message : err}`);
  }
  const grid = new Map();
  let prev = -1;
  let unchanged = 0;
  for (let i = 0; i < MAX_ROUNDS; i++) {
    const payload = unwrap(await page.evaluate(gridScript).catch(() => null));
    if (payload?.status === 'auth') throw new AuthRequiredError('www.instagram.com');
    for (const r of payload?.rows ?? []) if (!grid.has(r.id) || (!grid.get(r.id).alt && r.alt)) grid.set(r.id, r);
    if (grid.size >= limit || Date.now() > deadline) break;
    const count = Number(unwrap(await page.evaluate(scrollForMore).catch(() => 0))) || 0;
    unchanged = count === prev ? unchanged + 1 : 0;
    if (unchanged >= 2) break;
    prev = count;
  }
  // Explore always has something to show: an empty grid means the page did not come up as it should.
  if (!grid.size) throw new EmptyFeedError('SUSPECT_EMPTY', 'instagram explore-feed', 'no posts visible on the Explore grid');

  const rows = [...grid.values()].slice(0, limit).map((g) => ({
    id: g.id, url: g.url, author: null, text: isGeneratedAlt(g.alt) ? '' : String(g.alt).trim(), posted_at: null, detailed: false,
  }));
  // Open the posts whose grid text is missing first, then the rest in grid order.
  const toOpen = [...rows.filter((r) => !r.text), ...rows.filter((r) => r.text)].slice(0, details);
  for (const row of toOpen) {
    if (Date.now() > deadline) break;
    try {
      await page.goto(row.url, { settleMs: 2000 });
    } catch {
      continue;
    }
    const d = unwrap(await page.evaluate(detailScript).catch(() => null));
    if (d?.status === 'auth') throw new AuthRequiredError('www.instagram.com');
    if (!d) continue;
    const meta = parseDetailMeta(d.ogTitle, d.ogDescription);
    row.author = meta.author;
    if (meta.text) row.text = meta.text;
    row.posted_at = d.datetime && !Number.isNaN(Date.parse(d.datetime)) ? new Date(d.datetime).toISOString() : null;
    row.detailed = true;
  }
  return rows;
}

cli({
  site: 'instagram',
  name: 'explore-feed',
  access: 'read',
  description: 'Explore grid posts with shortcode id and url; opens up to --details posts for caption/author/time',
  domain: 'www.instagram.com',
  strategy: Strategy.COOKIE,
  browser: true,
  navigateBefore: false,
  args: [
    { name: 'limit', type: 'int', default: 24, help: `Number of posts (1-${MAX_LIMIT})` },
    { name: 'details', type: 'int', default: 10, help: `Posts to open for caption, author and time (0-${MAX_DETAILS})` },
  ],
  columns: ['id', 'url', 'author', 'text', 'posted_at', 'detailed'],
  func: exploreFeed,
});

export const __test__ = { isGeneratedAlt, shortcodeOf, parseDetailMeta, gridScript, detailScript, exploreFeed };
