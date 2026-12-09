// `reddit comment`: posts a comment on a Reddit post through Reddit's own web API, from the logged-in page.
//
// Ported from OpenCLI 2.0.3 (clis/reddit/comment.js), Copyright jackwener and the OpenCLI contributors,
// licensed under the Apache License 2.0 (see NOTICE and LICENSE-OPENCLI). Changed: imports point at this package;
// the modhash is read first in its own script, and the POST is a separate script run exactly once
// (`evaluateOnce`, or `armedSubmit` when `--armed-file` is given). The rows are unchanged: a refusal is a
// `status: failed` row whose message is Reddit's `CODE: text` or `HTTP nnn`.
import { ArgumentError, CommandExecutionError } from './errors.js';
import { cli, Strategy } from './registry.js';
import { fetchRedditJson } from './reddit-api.js';
import { armedSubmit, unwrap } from './write-plugin-helpers.js';

/** `t3_<id>` for a post id, a post URL or a fullname; a `t1_` comment fullname is kept (a reply to it). */
export function commentParent(value) {
    let postId = String(value ?? '').trim();
    const urlMatch = postId.match(/comments\/([a-z0-9]+)/);
    if (urlMatch) postId = urlMatch[1];
    if (!postId) throw new ArgumentError('A post id is required.');
    return postId.startsWith('t3_') || postId.startsWith('t1_') ? postId : 't3_' + postId;
}

/** The POST, as a page script that never throws: `{ ok, message }`. */
export function commentScript(fullname, text, modhash) {
    return `(async () => {
      try {
        const res = await fetch('/api/comment', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'parent=' + encodeURIComponent(${JSON.stringify(fullname)})
            + '&text=' + encodeURIComponent(${JSON.stringify(text)})
            + '&api_type=json'
            + ${JSON.stringify(modhash ? '&uh=' + encodeURIComponent(modhash) : '')},
        });
        if (!res.ok) return { ok: false, message: 'HTTP ' + res.status };
        const data = await res.json();
        const errors = data?.json?.errors;
        if (errors && errors.length > 0) {
          return { ok: false, message: errors.map(e => e.join(': ')).join('; ') };
        }
        return { ok: true, message: 'Comment posted on ' + ${JSON.stringify(fullname)} };
      } catch (e) {
        return { ok: false, message: e.toString() };
      }
    })()`;
}

cli({
    site: 'reddit',
    name: 'comment',
    access: 'write',
    description: 'Post a comment on a Reddit post',
    domain: 'reddit.com',
    strategy: Strategy.COOKIE,
    browser: true,
    navigateBefore: false,
    args: [
        { name: 'post-id', type: 'string', required: true, positional: true, help: 'Post ID (e.g. 1abc123) or fullname (t3_xxx)' },
        { name: 'text', type: 'string', required: true, positional: true, help: 'Comment text' },
        { name: 'armed-file', type: 'string', help: 'File created right before the POST; must not exist yet. From then on every failure is reported as "may be live"' },
    ],
    columns: ['status', 'message'],
    func: async (page, kwargs) => {
        const fullname = commentParent(kwargs['post-id']);
        const text = String(kwargs.text ?? '');
        const armedFile = String(kwargs['armed-file'] ?? '').trim();
        await page.goto('https://www.reddit.com');
        // Read before the write: a failure here means nothing was sent.
        const me = await fetchRedditJson(page, '/api/me.json', '/api/me.json');
        const modhash = typeof me?.data?.modhash === 'string' ? me.data.modhash : '';
        const script = commentScript(fullname, text, modhash);
        let result;
        if (armedFile) {
            result = await armedSubmit(page, armedFile, script);
        } else {
            if (typeof page.evaluateOnce !== 'function') throw new CommandExecutionError('This page cannot run a script exactly once (no evaluateOnce); refusing to submit.');
            result = unwrap(await page.evaluateOnce(script));
        }
        if (!result || typeof result.ok !== 'boolean') {
            return [{ status: 'failed', message: `reddit comment returned a malformed result: ${JSON.stringify(result)}` }];
        }
        return [{ status: result.ok ? 'success' : 'failed', message: result.message }];
    },
});
