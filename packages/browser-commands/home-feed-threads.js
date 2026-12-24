// threads home-feed [--limit N]
// Posts of the logged-in account's Threads home feed ("For you"), read from the page.
// Read-only: no like/follow/reply.
import { AuthRequiredError, CommandExecutionError, EmptyFeedError } from './errors.js';
import { cli, Strategy } from './registry.js';
import { requireLimit, unwrap } from './feed-plugin-helpers.js';

const MAX_LIMIT = 50;
const MAX_ROUNDS = 12;

/** "/@user/post/<code>" → { id, url, author } or null. */
function permalinkOf(href) {
  const m = String(href || '').match(/^(?:https?:\/\/(?:www\.)?threads\.(?:com|net))?\/@([\w.]+)\/post\/([A-Za-z0-9_-]+)\/?$/);
  return m ? { id: m[2], url: 'https://www.threads.com/@' + m[1] + '/post/' + m[2], author: m[1] } : null;
}

/** Caption spans in reading order → text; drops UI words ("Translate"), carousel counters ("1 / 2") and duplicates. */
function joinText(parts) {
  const UI = /(^|\s)(Translate|Dịch|See translation|Xem bản dịch)$/i;
  const seen = new Set();
  return parts
    .map((t) => String(t || '').replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').trim().replace(UI, '').trim())
    .filter((t) => t && !/^\d+(\s*\/\s*\d+)?$/.test(t) && !seen.has(t) && seen.add(t))
    .join('\n');
}

const extractScript = `(() => {
  const permalinkOf = ${permalinkOf.toString()};
  const joinText = ${joinText.toString()};
  if (/^\\/login/.test(location.pathname)) return { status: 'auth', rows: [] };
  const loggedIn = !!document.querySelector('svg[aria-label="Messages"], svg[aria-label="Tin nhắn"]') || !document.querySelector('a[href*="/login"]');
  const rows = [];
  const seen = new Set();
  // The timestamp link (<a href="/@user/post/<code>"><time datetime>) identifies a post; its pressable container holds the text.
  for (const time of document.querySelectorAll('a[href*="/post/"] time[datetime]')) {
    const link = time.closest('a');
    const p = permalinkOf(link.getAttribute('href'));
    if (!p || seen.has(p.id)) continue;
    const root = link.closest('[data-pressable-container]');
    if (!root) continue;
    seen.add(p.id);
    // Top-level dir=auto spans outside links/buttons that do not hold the timestamp: the post text.
    // Author, topic tag and counters are links/buttons; the time span wraps the permalink. Captions may hold @mention links and the Translate button.
    const spans = Array.from(root.querySelectorAll('span[dir="auto"]'))
      .filter((s) => !s.closest('a, [role="button"]') && !s.querySelector('time') && !(s.parentElement && s.parentElement.closest('span[dir="auto"]')));
    rows.push({ id: p.id, url: p.url, author: p.author, text: joinText(spans.map((s) => s.innerText)), posted_at: time.getAttribute('datetime') });
  }
  return { status: rows.length ? 'ok' : 'empty', rows, loggedIn, diagnostics: { times: document.querySelectorAll('time[datetime]').length, containers: document.querySelectorAll('[data-pressable-container]').length } };
})()`;

const waitForPosts = `(async () => {
  for (let i = 0; i < 30; i++) {
    if (/^\\/login/.test(location.pathname)) return 'auth';
    if (document.querySelector('a[href*="/post/"] time[datetime]')) return 'ready';
    await new Promise((r) => setTimeout(r, 500));
  }
  return 'timeout';
})()`;

const scrollForMore = `(async () => {
  window.scrollTo(0, document.body.scrollHeight);
  await new Promise((r) => setTimeout(r, 1500));
  return document.body.scrollHeight;
})()`;

async function homeFeed(page, kwargs) {
  const limit = requireLimit(kwargs.limit ?? 20, MAX_LIMIT);
  try {
    await page.goto('https://www.threads.com/', { settleMs: 3000 });
  } catch (err) {
    throw new CommandExecutionError(`Failed to open threads.com: ${err instanceof Error ? err.message : err}`);
  }
  if (unwrap(await page.evaluate(waitForPosts).catch(() => null)) === 'auth') throw new AuthRequiredError('www.threads.com');
  // Threads virtualizes the feed, so collect each round and merge by id.
  const merged = new Map();
  let payload = null;
  let prev = -1;
  let unchanged = 0;
  for (let i = 0; i < MAX_ROUNDS; i++) {
    // A failed round keeps the last good payload so rows already merged are not thrown away.
    payload = unwrap(await page.evaluate(extractScript).catch(() => null)) ?? payload;
    if (payload?.status === 'auth') throw new AuthRequiredError('www.threads.com');
    for (const r of payload?.rows ?? []) {
      const old = merged.get(r.id);
      if (!old || r.text.length > old.text.length) merged.set(r.id, r);
    }
    if (merged.size >= limit) break;
    const height = Number(unwrap(await page.evaluate(scrollForMore).catch(() => 0))) || 0;
    unchanged = height === prev ? unchanged + 1 : 0;
    if (unchanged >= 2) break;
    prev = height;
  }
  if (!payload || !Array.isArray(payload.rows)) throw new CommandExecutionError('threads home-feed returned a malformed extraction payload');
  if (!payload.loggedIn) throw new AuthRequiredError('www.threads.com', 'Threads shows the logged-out page: log in with this Chrome profile');
  // "For you" always has something to show: no posts means the page did not come up as it should.
  if (!merged.size) throw new EmptyFeedError('SUSPECT_EMPTY', 'threads home-feed', JSON.stringify(payload.diagnostics || {}));
  return [...merged.values()].slice(0, limit);
}

cli({
  site: 'threads',
  name: 'home-feed',
  access: 'read',
  description: 'Posts of the logged-in Threads home feed (id, url, author, text, posted_at)',
  domain: 'www.threads.com',
  strategy: Strategy.COOKIE,
  browser: true,
  navigateBefore: false,
  args: [{ name: 'limit', type: 'int', default: 20, help: `Number of posts (1-${MAX_LIMIT})` }],
  columns: ['id', 'url', 'author', 'text', 'posted_at'],
  func: homeFeed,
});

export const __test__ = { permalinkOf, joinText, extractScript, homeFeed };
