// facebook home-feed [--limit N]
// Posts of the logged-in account's news feed (Most recent when Facebook still offers it). Sponsored posts are skipped.
import { EmptyFeedError, EmptyResultError } from './errors.js';
import { cli, Strategy } from './registry.js';
import { collectPosts } from './facebook-post-extract.js';
import { requireLimit } from './feed-plugin-helpers.js';

const MAX_LIMIT = 50;
// "Most recent" feed; Facebook falls back to the ranked feed on the same page when it is not offered.
const HOME_URL = 'https://www.facebook.com/?sk=h_chr';

export async function homeFeed(page, kwargs) {
  const limit = requireLimit(kwargs.limit ?? 10, MAX_LIMIT);
  // News feed posts are farther apart (reels, suggestions), so allow more scroll rounds than a group page.
  const { status, rows, diagnostics } = await collectPosts(page, { url: HOME_URL, limit, home: true, maxRounds: 15 });
  if (status === 'suspect') throw new EmptyFeedError('SUSPECT_EMPTY', 'facebook home-feed', JSON.stringify(diagnostics));
  if (!rows.length) throw new EmptyResultError('facebook home-feed', `No posts visible (diagnostics: ${JSON.stringify(diagnostics)})`);
  return rows;
}

cli({
  site: 'facebook',
  name: 'home-feed',
  access: 'read',
  description: 'Posts of the logged-in news feed, Sponsored skipped (id, url, author, text, posted_at, comments)',
  domain: 'www.facebook.com',
  strategy: Strategy.COOKIE,
  browser: true,
  navigateBefore: false,
  args: [{ name: 'limit', type: 'int', default: 10, help: `Number of posts (1-${MAX_LIMIT})` }],
  columns: ['id', 'url', 'author', 'text', 'posted_at', 'comments'],
  func: homeFeed,
});
