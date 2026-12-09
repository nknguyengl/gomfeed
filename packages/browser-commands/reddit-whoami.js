// `reddit whoami: the logged-in Reddit user`.
//
// Ported from OpenCLI 2.0.3 (clis/reddit/whoami.js), Copyright jackwener and the OpenCLI contributors,
// licensed under the Apache License 2.0 (see NOTICE and LICENSE-OPENCLI). Changed: imports point at this package;
// the host opens https://www.reddit.com before the command runs.
import { AuthRequiredError, CommandExecutionError } from './errors.js';
import { cli, Strategy } from './registry.js';
import { redditFetchJson, throwRedditFetchFailure } from './reddit-api.js';

cli({
    site: 'reddit',
    name: 'whoami',
    access: 'read',
    description: 'Show the currently logged-in Reddit user',
    domain: 'reddit.com',
    strategy: Strategy.COOKIE,
    browser: true,
    navigateBefore: 'https://www.reddit.com',
    args: [],
    columns: ['field', 'value'],
    func: async (page) => {
        // Probe identity via /api/me.json. Reddit returns 200 with an empty
        // body for stale anonymous sessions, so 401/403 alone is not a
        // sufficient logged-out signal — we also verify `data.name` exists
        // (two-pronged auth detection from PR #1428).
        const result = await page.evaluate(`(async () => {
      const redditFetchJson = ${redditFetchJson.toString()};
      try {
        const res = await redditFetchJson('/api/me.json?raw_json=1');
        if (!res.ok) return { kind: 'fetch-failed', failure: res.failure, where: '/api/me.json' };
        const d = res.data;
        const me = d?.data;
        if (!me?.name) {
          return { kind: 'auth', detail: 'Not logged in to reddit.com (no identity in /api/me.json)' };
        }
        return { kind: 'ok', identity: me };
      } catch (e) {
        return { kind: 'exception', detail: String(e && e.message || e) };
      }
    })()`);

        if (result?.kind === 'fetch-failed') {
            throwRedditFetchFailure(result.failure, result.where);
        }
        if (result?.kind === 'auth') {
            throw new AuthRequiredError('reddit.com', result.detail);
        }
        if (result?.kind === 'exception') {
            throw new CommandExecutionError(`whoami failed: ${result.detail}`);
        }
        if (result?.kind !== 'ok') {
            throw new CommandExecutionError(`Unexpected result from reddit whoami: ${JSON.stringify(result)}`);
        }

        const u = result.identity;
        const created = u.created_utc
            ? new Date(u.created_utc * 1000).toISOString().split('T')[0]
            : null;
        const linkKarma = typeof u.link_karma === 'number' ? u.link_karma : null;
        const commentKarma = typeof u.comment_karma === 'number' ? u.comment_karma : null;
        const totalKarma = typeof u.total_karma === 'number'
            ? u.total_karma
            : (linkKarma != null && commentKarma != null ? linkKarma + commentKarma : null);
        const inboxCount = typeof u.inbox_count === 'number' ? u.inbox_count : null;

        return [
            { field: 'Username', value: 'u/' + u.name },
            { field: 'ID', value: u.id ? 't2_' + u.id : null },
            { field: 'Post Karma', value: linkKarma != null ? String(linkKarma) : null },
            { field: 'Comment Karma', value: commentKarma != null ? String(commentKarma) : null },
            { field: 'Total Karma', value: totalKarma != null ? String(totalKarma) : null },
            { field: 'Account Created', value: created },
            { field: 'Gold', value: u.is_gold ? 'Yes' : 'No' },
            { field: 'Mod', value: u.is_mod ? 'Yes' : 'No' },
            { field: 'Verified Email', value: u.has_verified_email ? 'Yes' : 'No' },
            { field: 'Has Mail', value: u.has_mail ? 'Yes' : 'No' },
            { field: 'Inbox Count', value: inboxCount != null ? String(inboxCount) : null },
        ];
    },
});
