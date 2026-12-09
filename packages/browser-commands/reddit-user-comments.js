// `reddit user-comments: a user's recent comments`.
//
// Ported from OpenCLI 2.0.3 (clis/reddit/user-comments.js), Copyright jackwener and the OpenCLI contributors,
// licensed under the Apache License 2.0 (see NOTICE and LICENSE-OPENCLI). Changed: imports point at this package;
// the host opens https://www.reddit.com before the command runs.
import { cli, Strategy } from './registry.js';
import { fetchRedditListing } from './reddit-api.js';

cli({
    site: 'reddit',
    name: 'user-comments',
    access: 'read',
    description: `View a Reddit user's comment history`,
    domain: 'reddit.com',
    strategy: Strategy.COOKIE,
    browser: true,
    navigateBefore: 'https://www.reddit.com',
    args: [
        { name: 'username', type: 'string', required: true, positional: true, help: 'Reddit username (no `u/` prefix needed)' },
        { name: 'limit', type: 'int', default: 15 },
    ],
    columns: ['subreddit', 'score', 'body', 'url'],
    func: async (page, kwargs) => {
        const username = String(kwargs.username ?? '');
        const name = username.startsWith('u/') ? username.slice(2) : username;
        const limit = kwargs.limit ?? 15;
        const children = await fetchRedditListing(page, '/user/' + encodeURIComponent(name) + '/comments.json?limit=' + limit + '&raw_json=1');
        return children.slice(0, limit).map(c => {
            let body = c.data.body || '';
            if (body.length > 300) body = body.slice(0, 300) + '...';
            return {
                subreddit: c.data.subreddit_name_prefixed,
                score: c.data.score,
                body: body,
                url: 'https://www.reddit.com' + c.data.permalink,
            };
        });
    },
});
