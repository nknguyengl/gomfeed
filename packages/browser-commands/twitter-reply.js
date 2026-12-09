// `twitter reply`: replies to a post through the X web composer.
//
// Ported from OpenCLI 2.0.3 (clis/twitter/reply.js), Copyright jackwener and the OpenCLI contributors,
// licensed under the Apache License 2.0 (see NOTICE and LICENSE-OPENCLI). Changed: imports point at this package;
// the image options were left out (the agent never attaches images); the click is a separate script run
// exactly once (`evaluateOnce`, or `armedSubmit` when `--armed-file` is given) and the success toast is
// polled from here, so no long-running page script can be cut off by X's navigation after the click.
// Messages of failures before the click are kept word for word: the agent reads them as "not posted".
import { ArgumentError, CommandExecutionError, TimeoutError } from './errors.js';
import { cli, Strategy } from './registry.js';
import { parseTweetUrl, unwrapBrowserResult } from './twitter-helpers.js';
import { armedSubmit, maybePosted, sleep } from './write-plugin-helpers.js';

const COMPOSER_SELECTOR = '[data-testid="tweetTextarea_0"]';
/** Poll interval and time limits; tests shorten them. */
export const timing = { pollMs: 500, submitMs: 15_000, composerMs: 15_000 };
const TOAST_MARK = 'data-sc-before-reply-toast';

const VISIBLE_FN = `const visible = (el) => !!el && (el.offsetParent !== null || el.getClientRects().length > 0);`;
const ENABLED_BUTTON_FN = `const enabledButton = () => Array.from(document.querySelectorAll('[data-testid="tweetButton"], [data-testid="tweetButtonInline"]'))
  .find((el) => visible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true');`;

function buildReplyComposerUrl(rawUrl) {
    const target = parseTweetUrl(rawUrl);
    return `https://x.com/compose/post?in_reply_to=${target.id}`;
}

function requireReplyActionResult(value, context) {
    const result = unwrapBrowserResult(value);
    if (!result || typeof result !== 'object' || Array.isArray(result) || typeof result.ok !== 'boolean') {
        throw new CommandExecutionError(`${context} returned a malformed result.`);
    }
    if (Object.prototype.hasOwnProperty.call(result, 'message') && result.message != null && typeof result.message !== 'string') {
        throw new CommandExecutionError(`${context} returned a malformed message.`);
    }
    if (Object.prototype.hasOwnProperty.call(result, 'url') && result.url != null && typeof result.url !== 'string') {
        throw new CommandExecutionError(`${context} returned a malformed status url.`);
    }
    return result;
}

function validateReplyStatusUrl(result) {
    if (!result.url) return;
    let url;
    try {
        url = new URL(result.url);
    } catch {
        throw new CommandExecutionError('Twitter reply completion returned a malformed status url.');
    }
    const hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    const match = url.pathname.match(/^\/([^/]+)\/status\/(\d+)\/?$/);
    if (!['x.com', 'twitter.com', 'mobile.twitter.com'].includes(hostname) || !match) {
        throw new CommandExecutionError('Twitter reply completion returned a malformed status url.');
    }
}

/** Polls until the reply composer is on the page; false after the timeout. */
async function composerShown(page) {
    const rounds = Math.ceil(timing.composerMs / timing.pollMs);
    for (let i = 0; i < rounds; i++) {
        if (await page.evaluate(`!!document.querySelector(${JSON.stringify(COMPOSER_SELECTOR)})`).catch(() => false)) return true;
        await sleep(timing.pollMs);
    }
    return false;
}

async function openReplyComposer(page, rawUrl) {
    await page.goto(buildReplyComposerUrl(rawUrl), { waitUntil: 'load', settleMs: 2500 });
    if (await composerShown(page)) return { ok: true };
    // X sometimes leaves /compose/post?in_reply_to=<id> on the Home timeline behind a loading dialog. Fall
    // back to the post's own page and click its visible Reply action.
    await page.goto(rawUrl, { waitUntil: 'load', settleMs: 2500 });
    const clicked = requireReplyActionResult(await page.evaluate(`(() => {
        ${VISIBLE_FN}
        const buttons = Array.from(document.querySelectorAll('[data-testid="reply"]'));
        const btn = buttons.find((el) => visible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true');
        if (!btn) return { ok: false, message: 'Could not find the reply button on the target tweet.' };
        btn.click();
        return { ok: true };
    })()`), 'Twitter target reply click');
    if (!clicked.ok) return clicked;
    if (await composerShown(page)) return { ok: true };
    return { ok: false, message: 'Could not open the reply composer.' };
}

async function insertReplyText(page, text) {
    return requireReplyActionResult(await page.evaluate(`(async () => {
      try {
          ${VISIBLE_FN}
          const boxes = Array.from(document.querySelectorAll(${JSON.stringify(COMPOSER_SELECTOR)}));
          const box = boxes.find(visible) || boxes[0];
          if (!box) {
              return { ok: false, message: 'Could not find the reply text area. Are you logged in?' };
          }
          box.focus();
          const textToInsert = ${JSON.stringify(text)};
          // execCommand('insertText') is more reliable with X's Draft.js editor.
          if (!document.execCommand('insertText', false, textToInsert)) {
              const dataTransfer = new DataTransfer();
              dataTransfer.setData('text/plain', textToInsert);
              box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dataTransfer, bubbles: true, cancelable: true }));
          }
          await new Promise(r => setTimeout(r, 1000));
          const normalize = s => String(s || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim();
          const actual = box.innerText || box.textContent || '';
          if (!normalize(actual).includes(normalize(textToInsert))) {
              return { ok: false, message: 'Could not verify reply text in the composer after typing.', actualText: actual };
          }
          return { ok: true };
      } catch (e) {
          return { ok: false, message: e.toString() };
      }
  })()`), 'Twitter reply text insertion');
}

/** Waits (without clicking) until the Reply button is enabled, then marks the toasts already shown. */
async function waitForReplyButton(page) {
    const rounds = Math.ceil(timing.submitMs / timing.pollMs);
    for (let i = 0; i < rounds; i++) {
        const ready = await page.evaluate(`(() => {
            ${VISIBLE_FN}
            ${ENABLED_BUTTON_FN}
            if (!enabledButton()) return false;
            for (const toast of Array.from(document.querySelectorAll('[role="alert"], [data-testid="toast"]'))) {
                if (visible(toast)) toast.setAttribute(${JSON.stringify(TOAST_MARK)}, 'true');
            }
            return true;
        })()`).catch(() => false);
        if (ready) return { ok: true };
        await sleep(timing.pollMs);
    }
    return { ok: false, message: 'Reply button is disabled or not found.' };
}

/** The one click. Returns `{ ok: false }` only when the button was gone, so nothing was clicked. */
const CLICK_SCRIPT = `(() => {
    ${VISIBLE_FN}
    ${ENABLED_BUTTON_FN}
    const btn = enabledButton();
    if (!btn) return { ok: false, message: 'Reply button is disabled or not found.' };
    btn.click();
    return { ok: true };
})()`;

const DETECT_SCRIPT = `(() => {
    ${VISIBLE_FN}
    const statusUrl = (root) => {
        if (!root || typeof root.querySelectorAll !== 'function') return undefined;
        for (const link of Array.from(root.querySelectorAll('a[href*="/status/"]'))) {
            const href = link.href || link.getAttribute('href') || '';
            if (!href) continue;
            try {
                const url = new URL(href, window.location.origin);
                const hostname = url.hostname.toLowerCase().replace(/^www\\./, '');
                if (!['x.com', 'twitter.com', 'mobile.twitter.com'].includes(hostname)) continue;
                if (/^\\/([^/]+)\\/status\\/(\\d+)\\/?$/.test(url.pathname)) return url.href;
            } catch {}
        }
        return undefined;
    };
    const toasts = Array.from(document.querySelectorAll('[role="alert"], [data-testid="toast"]'))
        .filter((el) => visible(el) && !el.hasAttribute(${JSON.stringify(TOAST_MARK)}));
    const successToast = toasts.find((el) => /sent|posted|your post was sent|your tweet was sent/i.test(el.textContent || ''));
    if (successToast) return { ok: true, message: 'Reply posted successfully.', url: statusUrl(successToast) };
    const alert = toasts.find((el) => /failed|error|try again|not sent|could not/i.test(el.textContent || ''));
    if (alert) return { ok: false, message: (alert.textContent || 'Reply failed to post.').trim() };
    return { ok: false, pending: true };
})()`;

/** Polls for a fresh success or failure toast. A page error while X navigates counts as "not yet". */
async function waitForReplySent(page) {
    const rounds = Math.ceil(timing.submitMs / timing.pollMs);
    for (let i = 0; i < rounds; i++) {
        await sleep(timing.pollMs);
        const raw = await page.evaluate(DETECT_SCRIPT).catch(() => null);
        if (raw == null) continue;
        const result = requireReplyActionResult(raw, 'Twitter reply completion');
        if (result.pending) continue;
        validateReplyStatusUrl(result);
        return result;
    }
    return { ok: false, unconfirmed: true, message: 'Reply submission did not complete before timeout.' };
}

cli({
    site: 'twitter',
    name: 'reply',
    access: 'write',
    description: 'Reply to a specific tweet',
    domain: 'x.com',
    strategy: Strategy.UI,
    browser: true,
    args: [
        { name: 'url', type: 'string', required: true, positional: true, help: 'The URL of the tweet to reply to' },
        { name: 'text', type: 'string', required: true, positional: true, help: 'The text content of your reply' },
        { name: 'armed-file', type: 'string', help: 'File created right before the click; must not exist yet. From then on every failure is reported as "may be live"' },
    ],
    columns: ['status', 'message', 'text', 'url'],
    func: async (page, kwargs) => {
        const text = String(kwargs.text ?? '');
        if (!text.trim()) throw new ArgumentError('Reply text must not be empty.');
        const armedFile = String(kwargs['armed-file'] ?? '').trim();

        const composer = await openReplyComposer(page, kwargs.url);
        if (!composer.ok) {
            throw new CommandExecutionError(composer.message ?? 'Could not open the reply composer.', 'Open the tweet in the browser and check whether the reply box is available.');
        }
        const typed = await insertReplyText(page, text);
        if (!typed.ok) throw new CommandExecutionError(typed.message, 'Nothing was posted. Open the tweet in the browser and retry.');
        const ready = await waitForReplyButton(page);
        if (!ready.ok) throw new CommandExecutionError(ready.message, 'Nothing was posted. Open the tweet in the browser and retry.');

        let clicked;
        if (armedFile) {
            clicked = await armedSubmit(page, armedFile, CLICK_SCRIPT);
        } else {
            if (typeof page.evaluateOnce !== 'function') throw new CommandExecutionError('This page cannot run a script exactly once (no evaluateOnce); refusing to submit.');
            clicked = unwrapBrowserResult(await page.evaluateOnce(CLICK_SCRIPT));
        }
        if (clicked && clicked.ok === false) throw new CommandExecutionError(clicked.message ?? 'Reply button is disabled or not found.', 'Nothing was posted. Open the tweet in the browser and retry.');

        try {
            const result = await waitForReplySent(page);
            if (result.unconfirmed) {
                throw new TimeoutError('twitter reply', timing.submitMs / 1000, `${result.message} Check the tweet before retrying; the reply may already be live.`);
            }
            if (!result.ok) throw new CommandExecutionError(result.message, 'X showed an error after the click. Check the tweet before retrying.');
            return [{ status: 'success', message: result.message, text, ...(result.url ? { url: result.url } : {}) }];
        } catch (err) {
            throw armedFile ? maybePosted(err) : err;
        }
    },
});
