// facebook group-feed --group <id|slug> [--limit N]
// Newest posts of one Facebook group (needs the account to be a member for private groups).
import { ArgumentError, EmptyResultError } from './errors.js';
import { cli, Strategy } from './registry.js';
import { collectPosts, extractScript, parseTooltip } from './facebook-post-extract.js';
import { requireLimit as limitUpTo } from './feed-plugin-helpers.js';

const MAX_LIMIT = 50;
const requireLimit = (value) => limitUpTo(value, MAX_LIMIT);

function requireGroup(value) {
  const g = String(value ?? '').trim().replace(/^https?:\/\/(www\.|m\.)?facebook\.com\/groups\//, '').replace(/[/?#].*$/, '');
  if (!/^[\w.-]+$/.test(g)) throw new ArgumentError('--group must be a group id or slug');
  return g;
}

async function groupFeed(page, kwargs) {
  const group = requireGroup(kwargs.group);
  const limit = requireLimit(kwargs.limit ?? 10);
  const { status, rows, diagnostics } = await collectPosts(page, { url: `https://www.facebook.com/groups/${group}/?sorting_setting=CHRONOLOGICAL`, limit });
  if (status === 'not_member') throw new EmptyResultError('facebook group-feed', 'This account is not a member of the group');
  if (!rows.length) throw new EmptyResultError('facebook group-feed', `No posts visible (diagnostics: ${JSON.stringify(diagnostics)})`);
  return rows;
}

cli({
  site: 'facebook',
  name: 'group-feed',
  access: 'read',
  description: 'Newest posts of a Facebook group (id, url, author, text, posted_at)',
  domain: 'www.facebook.com',
  strategy: Strategy.COOKIE,
  browser: true,
  navigateBefore: false,
  args: [
    { name: 'group', type: 'str', required: true, help: 'Group id or slug' },
    { name: 'limit', type: 'int', default: 10, help: `Number of posts (1-${MAX_LIMIT})` },
  ],
  columns: ['id', 'url', 'author', 'text', 'posted_at'],
  func: groupFeed,
});

export const __test__ = { requireGroup, requireLimit, extractScript, parseTooltip };
