// Shared Facebook post extraction for `facebook group-feed` and `facebook home-feed`.
// Registers no command itself.
import { AuthRequiredError, CommandExecutionError } from './errors.js';
import { unwrap } from './feed-plugin-helpers.js';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/**
 * Timestamp tooltip → ISO in the browser's local time, or null.
 * "Tuesday 17 November 2026 at 21:50", "Tuesday, November 17, 2026 at 9:50 PM", "Thứ Ba, 17 Tháng 11, 2026 lúc 21:50".
 * Serialized into the page script, so it must stay self-contained.
 */
export function parseTooltip(text, nowMs) {
  const t = String(text || '').toLowerCase();
  let day = null, month = null;
  const vi = t.match(/(\d{1,2})\s+tháng\s+(\d{1,2})/);
  if (vi) { day = Number(vi[1]); month = Number(vi[2]); }
  else for (let i = 0; i < MONTHS.length && !month; i++) {
    const m = t.match(new RegExp('(\\d{1,2})\\s+' + MONTHS[i] + '|' + MONTHS[i] + '\\s+(\\d{1,2})'));
    if (m) { day = Number(m[1] || m[2]); month = i + 1; }
  }
  const time = t.match(/(\d{1,2}):(\d{2})\s*(am|pm|sa|ch)?/);
  if (!day || !month || !time) return null;
  let hour = Number(time[1]) % (time[3] ? 12 : 24);
  if (time[3] === 'pm' || time[3] === 'ch') hour += 12;
  const year = Number((t.match(/\b(20\d{2})\b/) || [])[1]) || new Date(nowMs).getFullYear();
  return new Date(year, month - 1, day, hour, Number(time[2])).toISOString();
}

/**
 * Permalink href → canonical post url, or ''. Serialized into the page script, so it must stay self-contained.
 * Group posts seen outside the group ("/groups/<g>/?multi_permalinks=<id>") become "/groups/<g>/posts/<id>/" so they
 * share the id with the group-feed source. `media` also accepts standalone videos and reels (news feed only).
 */
export function canonicalPostUrl(href, media) {
  const h = String(href || '');
  const multi = h.match(/^(https?:\/\/[^/]+)\/groups\/([^/?#]+)\/?\?(?:.*&)?multi_permalinks=(\d+)/);
  if (multi) return multi[1] + '/groups/' + multi[2] + '/posts/' + multi[3] + '/';
  if (/story_fbid=/.test(h)) {
    const base = h.split('?')[0];
    const q = new URLSearchParams(h.split('?')[1] || '');
    return base + '?story_fbid=' + q.get('story_fbid') + (q.get('id') ? '&id=' + q.get('id') : '');
  }
  if (/\/groups\/[^/]+\/posts\/|\/groups\/[^/]+\/permalink\/|\/posts\/pfbid/i.test(h)) return h.split('?')[0];
  if (media && /\/videos\/\d+|\/reel\/\d+/.test(h)) return h.split('?')[0];
  return '';
}

/** Post id inside a canonical url, or null. Mirrors facebookIdFromUrl in src/channels/facebook-channel.ts. */
export function postIdOf(url) {
  const m = String(url || '').match(/\/(?:posts|permalink)\/(\d+|pfbid\w+)/) || String(url || '').match(/story_fbid=(\d+)/) || String(url || '').match(/\/(?:videos|reel)\/(\d+)/);
  return m ? m[1] : null;
}

/**
 * The words of a post's comment counter ("12 comments", "1,2K bình luận") → the number, or null for any other text.
 * Serialized into the page script, so it must stay self-contained.
 */
export function parseCommentCount(text) {
  const m = String(text || '').trim().match(/^(\d[\d.,\s]*?)\s*(k|nghìn|m|tr|triệu)?\s+(?:comments?|bình luận)$/i);
  if (!m) return null;
  const unit = (m[2] || '').toLowerCase();
  // Before a unit the separator is a decimal mark in both languages; without one it groups thousands.
  if (!unit) return /^\d{1,3}(?:[.,\s]\d{3})*$|^\d+$/.test(m[1]) ? Number(m[1].replace(/[.,\s]/g, '')) : null;
  const n = Number(m[1].replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n * (unit === 'k' || unit === 'nghìn' ? 1e3 : 1e6)) : null;
}

/**
 * Runs in the page. Returns { status, rows, pending, diagnostics }. Kept self-contained (serialized into evaluate).
 * opts.home: news feed mode (videos/reels allowed, posts whose timestamp never resolves are treated as Sponsored).
 */
export function extractScript(limit, now, opts = {}) {
  const home = Boolean(opts.home);
  return `(() => {
    const limit = ${limit};
    const now = ${now};
    const home = ${home};
    const clean = (v) => String(v || '').replace(/[\\u200b-\\u200f\\u202a-\\u202e\\u2060\\ufeff]/g, '').replace(/[ \\t]+/g, ' ').trim();
    const textOf = (el) => clean(el && el.innerText);
    const label = (el) => clean(el && el.getAttribute && el.getAttribute('aria-label'));
    const MONTHS = ${JSON.stringify(MONTHS)};
    const parseTooltip = ${parseTooltip.toString()};
    const canonicalPostUrl = ${canonicalPostUrl.toString()};
    const postIdOf = ${postIdOf.toString()};
    const parseCommentCount = ${parseCommentCount.toString()};
    // Newer layouts append the author: "Actions for this post by <name>".
    const MENU = /^(Actions for this post|Hành động với bài viết này|此帖子的操作|针对此帖子的操作)(\\s|$)/i;

    const path = location.pathname || '';
    const body = textOf(document.body);
    if (/^\\/(login|checkpoint)(\\/|$|\\.php)/.test(path)) return { status: path.includes('checkpoint') ? 'checkpoint' : 'auth', rows: [] };
    if (/You must log in to continue|Log in to Facebook|Đăng nhập Facebook/i.test(body) && !document.querySelector('[role="feed"], [role="main"] [aria-label^="Actions for this post"]')) return { status: 'auth', rows: [] };

    function postUrl(root) {
      for (const a of root.querySelectorAll('a[href]')) {
        const url = canonicalPostUrl(a.href || '', home);
        if (url) return url;
      }
      // Photo posts carry the post id as "set=gm.<id>" (group page) or "set=pcb.<id>" (news feed) before the timestamp link is filled in.
      const set = Array.from(root.querySelectorAll('a[href*="set=gm."], a[href*="set=pcb."]')).map((a) => (a.href.match(/set=(?:gm|pcb)\\.(\\d+)/) || [])[1]).find(Boolean);
      const groupLink = Array.from(root.querySelectorAll('a[href*="/groups/"]')).map((a) => (a.href.match(/\\/groups\\/(\\d+|[\\w.-]+)\\//) || [])[1]).find(Boolean);
      const group = (path.match(/^\\/groups\\/([^/]+)/) || [])[1] || groupLink;
      return set && group ? location.origin + '/groups/' + group + '/posts/' + set + '/' : '';
    }

    /** Relative time on the post's permalink ("3h", "2 giờ", "Yesterday", "12 tháng 11") → ISO, or null. */
    function postedAt(root) {
      const stamped = root.querySelector('[data-sc-time]');
      if (stamped) return parseTooltip(stamped.getAttribute('data-sc-time'), now);
      for (const a of root.querySelectorAll('a[href]')) {
        if (!canonicalPostUrl(a.href || '', home)) continue;
        const t = clean(a.getAttribute('aria-label') || a.innerText).toLowerCase();
        const m = t.match(/^(\\d+)\\s*(s|giây|m|min|phút|h|hr|giờ|d|ngày|w|tuần)\\b/);
        if (m) {
          const unit = { s: 1, 'giây': 1, m: 60, min: 60, 'phút': 60, h: 3600, hr: 3600, 'giờ': 3600, d: 86400, 'ngày': 86400, w: 604800, 'tuần': 604800 }[m[2]];
          return new Date(now - Number(m[1]) * unit * 1000).toISOString();
        }
        if (/^(just now|vừa xong)/.test(t)) return new Date(now).toISOString();
        if (/^(yesterday|hôm qua)/.test(t)) return new Date(now - 86400000).toISOString();
      }
      return null;
    }

    function author(root) {
      // The menu label names the poster ("Actions for this post by <name>"); in the news feed the first header
      // link of a group post is the group, so prefer the label there.
      const menu = Array.from(root.querySelectorAll('[aria-label]')).find((el) => MENU.test(label(el)));
      const by = (label(menu).match(/ by (.+)$/) || [])[1];
      if (home && by && by.length <= 80) return by;
      const t = textOf(root.querySelector('h2 a[href], h3 a[href], h4 a[href], strong a[href]'));
      if (t && t.length <= 80) return t;
      return by && by.length <= 80 ? by : null;
    }

    function content(root) {
      const msg = root.querySelector('[data-ad-preview="message"], [data-ad-comet-preview="message"]');
      if (msg) return textOf(msg);
      const seen = new Set();
      return Array.from(root.querySelectorAll('div[dir="auto"]'))
        .map(textOf)
        .filter((t) => t.length > 10 && !seen.has(t) && seen.add(t) && !/^(Like|Comment|Share|Thích|Bình luận|Chia sẻ)$/i.test(t))
        .join('\\n');
    }

    /** The number on the post's comment counter, or null when the page shows none: no counter is not zero comments. */
    function comments(root) {
      for (const el of root.querySelectorAll('[role="button"], a, span')) {
        if (el.closest('[data-ad-preview="message"], [data-ad-comet-preview="message"]')) continue;
        const n = parseCommentCount(label(el)) ?? parseCommentCount(textOf(el));
        if (n !== null) return n;
      }
      return null;
    }

    // One post = highest ancestor of a post menu that still contains exactly one post menu.
    const containers = [];
    const seenNodes = new Set();
    const menus = Array.from(document.querySelectorAll('[aria-label]')).filter((el) => MENU.test(label(el)));
    const count = (n) => Array.from(n.querySelectorAll('[aria-label]')).filter((el) => MENU.test(label(el))).length;
    for (const menu of menus) {
      let node = menu.parentElement, best = null;
      for (let d = 0; d < 22 && node && node !== document.body; d++, node = node.parentElement) {
        if (['main', 'feed', 'region'].includes(node.getAttribute('role') || '')) break;
        if (count(node) === 1) best = node; else break;
      }
      if (best && !seenNodes.has(best)) { seenNodes.add(best); containers.push(best); }
    }
    for (const el of document.querySelectorAll('[role="feed"] [role="article"]')) if (!el.parentElement.closest('[role="article"]') && !seenNodes.has(el)) { seenNodes.add(el); containers.push(el); }

    // Facebook leaves the timestamp link as href="?..." until a real hover; mark it so the caller can hover it.
    // Only rendered links: posts scrolled away keep a 0x0 obfuscated "?" link that never gets a tooltip.
    const pending = [];
    let nextMark = document.querySelectorAll('[data-sc-ts]').length;
    const visible = (a) => a.getBoundingClientRect().width > 0;
    for (const c of containers.slice(0, limit)) {
      // Group feeds re-hover a slow link every round; the home feed stops after the second miss (Sponsored).
      if (c.querySelector(home ? '[data-sc-time], [data-sc-unresolved="2"]' : '[data-sc-time]')) continue;
      const a = Array.from(c.querySelectorAll('a[data-sc-ts], a[href^="?"]')).find(visible);
      if (!a) continue;
      if (!a.hasAttribute('data-sc-ts')) a.setAttribute('data-sc-ts', String(nextMark++));
      pending.push(a.getAttribute('data-sc-ts'));
    }

    const rows = [];
    const seenUrls = new Set();
    let sponsored = 0;
    // Frames without a post link: neither an ad nor a post without words, so the page is not what this script knows.
    let unread = 0;
    for (const c of containers) {
      // A hovered timestamp that never turns into a permalink is the "Sponsored" label.
      if (home && c.querySelector('[data-sc-unresolved="2"]') && !c.querySelector('[data-sc-time]')) { sponsored++; continue; }
      const url = postUrl(c);
      if (!url) { unread++; continue; }
      if (seenUrls.has(url)) continue;
      seenUrls.add(url);
      const text = content(c);
      if (!text) continue;
      rows.push({ id: postIdOf(url), url, author: author(c), text, posted_at: postedAt(c), comments: comments(c) });
      if (rows.length >= limit) break;
    }

    // The label "Nhóm Riêng tư" under the group's name is shown to members too, so it proves nothing.
    const notMember = !home && /Join group|Tham gia nhóm|This group is private|Đây là nhóm riêng tư/i.test(body) && !document.querySelector('[role="feed"]');
    const loading = Array.from(document.querySelectorAll('[role="main"] [role="progressbar"], [role="main"] [aria-busy="true"], [role="feed"] [role="progressbar"], [role="feed"] [aria-busy="true"], [role="feed"] [data-visualcompletion="loading-state"]')).some(visible);
    const feed = Boolean(document.querySelector('[role="feed"]'));
    return { status: rows.length ? 'ok' : notMember ? 'not_member' : 'empty', rows, pending, diagnostics: { menus: menus.length, containers: containers.length, sponsored, unread, loading, feed } };
  })()`;
}

/**
 * After hovering a timestamp link: copy the visible tooltip ("Tuesday 17 November 2026 at 21:50") onto the link.
 * The previous post's tooltip lingers for a moment, so wait for a different one; after ~2s accept a repeat (same minute).
 * A link whose href is still "?..." after the wait counts a miss in data-sc-unresolved; two misses mean it never resolves (Sponsored).
 */
const stampTooltip = (mark, prev) => `(async () => {
  const a = document.querySelector('[data-sc-ts="${mark}"]');
  const visibleTip = () => Array.from(document.querySelectorAll('[role="tooltip"]'))
    .filter((e) => e.getBoundingClientRect().width > 0).map((e) => (e.innerText || '').trim()).filter(Boolean).pop();
  for (let i = 0; i < 20 && a; i++) {
    const tip = visibleTip();
    const filled = !(a.getAttribute('href') || '?').startsWith('?');
    if (tip && filled && (tip !== ${JSON.stringify(prev)} || i === 19)) { a.setAttribute('data-sc-time', tip); return tip; }
    await new Promise((r) => setTimeout(r, 100));
  }
  if (a && (a.getAttribute('href') || '?').startsWith('?')) a.setAttribute('data-sc-unresolved', String(Number(a.getAttribute('data-sc-unresolved') || 0) + 1));
  return null;
})()`;

/**
 * Whether a read without posts looks wrong rather than quiet. Running out of time waiting for a post proves
 * nothing (a group with no posts always does), so it takes a feed that never showed, one still loading its
 * first frames at the end, or frames that could not be read. Ads and posts without words are explained, hence
 * not suspicious, also while the feed loads more of them.
 */
export const looksWrong = ({ feed, frames, loading, unread }) => !feed || (loading && !frames) || unread > 0;

/** Expand "See more" so posts are not truncated. */
const expandSeeMore = `(async () => {
  let n = 0;
  for (const b of document.querySelectorAll('[role="button"]')) if (/^(See more|Xem thêm)$/i.test((b.innerText || '').trim())) { try { b.click(); n++; } catch {} }
  if (n) await new Promise((r) => setTimeout(r, 400));
  return n;
})()`;

/** Scroll to load more posts; returns a size that stops growing at the end of the feed. */
const scrollForMore = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.scrollTo(0, document.body.scrollHeight);
  await sleep(1500);
  const feed = document.querySelector('[role="feed"]');
  return feed ? feed.children.length : document.body.scrollHeight;
})()`;

/** The feed first renders "Loading..." placeholders; wait (max ~15s) until a real post or a login page shows up. */
const waitForPosts = `(async () => {
  for (let i = 0; i < 30; i++) {
    if (/^\\/(login|checkpoint)/.test(location.pathname)) return 'auth';
    if (document.querySelector('[data-ad-preview="message"], [data-ad-comet-preview="message"], [aria-label^="Actions for this post"], [aria-label^="Hành động với bài viết này"]')) return 'ready';
    await new Promise((r) => setTimeout(r, 500));
  }
  return 'timeout';
})()`;

/**
 * Opens `url`, then scrolls, hovers timestamps and extracts until `limit` posts are merged or the feed stops growing.
 * Facebook unmounts posts scrolled out of view, so posts are collected while on screen and merged by url.
 * Returns { status, rows, diagnostics }; throws AuthRequiredError on login/checkpoint. `status` is `ok`, and
 * without rows `not_member`, `suspect` (see `looksWrong`) or `empty`.
 */
// Stay well inside the time the agent gives a command; stop scrolling/hovering before that and return what was read.
const DEFAULT_BUDGET_MS = 45_000;

export async function collectPosts(page, { url, limit, home = false, maxRounds = 10, budgetMs = DEFAULT_BUDGET_MS }) {
  const deadline = Date.now() + budgetMs;
  try {
    await page.goto(url, { settleMs: 4000 });
  } catch (err) {
    throw new CommandExecutionError(`Failed to open ${url}: ${err instanceof Error ? err.message : err}`);
  }
  await page.evaluate(waitForPosts).catch(() => null);
  // A failed evaluate keeps the last good payload so rows already merged are not thrown away.
  const extract = async () => unwrap(await page.evaluate(extractScript(limit, Date.now(), { home })).catch(() => null)) ?? payload;
  const merged = new Map();
  const merge = (rows) => {
    for (const r of rows) {
      const old = merged.get(r.url);
      if (!old) merged.set(r.url, r);
      else merged.set(r.url, { ...old, author: old.author || r.author, posted_at: old.posted_at || r.posted_at, text: r.text.length > old.text.length ? r.text : old.text, comments: r.comments ?? old.comments });
    }
  };
  let payload = null;
  let prev = -1;
  let unchanged = 0;
  let prevTip = null;
  let sponsored = 0;
  // Frames leave the page once scrolled away: what they were is kept from the last round that had any.
  let feed = false;
  let frames = false;
  let unread = 0;
  for (let i = 0; i < maxRounds; i++) {
    await page.evaluate(expandSeeMore).catch(() => 0);
    payload = await extract();
    if (payload?.status === 'auth' || payload?.status === 'checkpoint') break;
    if (payload?.pending?.length && page.hover) {
      for (const mark of payload.pending) {
        if (Date.now() > deadline) break;
        const ok = await page.hover(`[data-sc-ts="${mark}"]`).then(() => true, () => false);
        const tip = ok ? unwrap(await page.evaluate(stampTooltip(mark, prevTip)).catch(() => null)) : null;
        if (tip) prevTip = tip;
      }
      payload = await extract();
    }
    if (Array.isArray(payload?.rows)) merge(payload.rows);
    sponsored = Math.max(sponsored, Number(payload?.diagnostics?.sponsored) || 0);
    if (payload?.diagnostics?.containers > 0) {
      frames = true;
      unread = payload.diagnostics.unread;
    }
    feed ||= frames || Boolean(payload?.diagnostics?.feed);
    if (merged.size >= limit || Date.now() > deadline) break;
    const size = Number(unwrap(await page.evaluate(scrollForMore).catch(() => 0))) || 0;
    unchanged = size === prev ? unchanged + 1 : 0;
    if (unchanged >= 2) break;
    prev = size;
  }
  if (!payload || !Array.isArray(payload.rows)) throw new CommandExecutionError('facebook extraction returned a malformed payload');
  if (payload.status === 'checkpoint') throw new AuthRequiredError('www.facebook.com', 'Facebook checkpoint: open Chrome and resolve the checkpoint');
  if (payload.status === 'auth') throw new AuthRequiredError('www.facebook.com');
  const diagnostics = { ...(payload.diagnostics || {}), sponsored, unread, feed, frames };
  const status = merged.size ? 'ok' : payload.status === 'not_member' ? 'not_member' : looksWrong(diagnostics) ? 'suspect' : 'empty';
  return { status, rows: [...merged.values()].slice(0, limit), diagnostics };
}
