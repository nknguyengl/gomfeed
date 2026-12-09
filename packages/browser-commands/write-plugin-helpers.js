// Shared helpers for the comment commands (`<site> post-comment`, `<site> find-comment`). Registers no command.
//
// Error contract with the agent: everything that fails BEFORE the submit is thrown as a CliError whose code
// is `SC_<ErrorCode>` (SC_NEED_LOGIN, SC_FORBIDDEN, SC_NOT_FOUND, SC_DUPLICATE, ...), meaning "definitely not
// posted". Anything thrown after the submit is SC_WRITE_UNKNOWN: the comment may be live.
// The code alone is not trusted by the agent: right before the submit the command writes the `--armed-file`
// marker, and once that file exists the agent treats every outcome but a confirmed post as unknown.
//
// Completeness rule shared by post-comment and find-comment: "the account has no comment here" is only
// said after the whole comment list was read. Anything short of that (a read error, a page still loading,
// a cursor or "more" left, a round limit reached) throws, so a verify fails (retryable) instead of saying
// found:false, and a pre-check refuses instead of posting a second comment.
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ArgumentError, AuthRequiredError, CliError, CommandExecutionError, EmptyResultError } from './errors.js';

/** page.evaluate may wrap its result as { data }. */
export const unwrap = (v) => (v && typeof v === 'object' && !Array.isArray(v) && 'data' in v ? v.data : v);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Waits on the page (the page driver's wait settles on a stable DOM for >= 1 s), or plainly when it has none. */
export const pause = (page, seconds) => (typeof page.wait === 'function' ? page.wait(seconds) : sleep(seconds * 1000));

/** Attribute the page scripts put on the composer they found, so fillText can target it by selector. */
export const COMPOSER_MARK = 'data-sc-composer';

/** Attribute put on the target post's container: every query and every screenshot stays inside it. */
export const POST_MARK = 'data-sc-post';

/** Extra element a screenshot may show besides the post container (a reply dialog opened over it). */
export const SHOT_MARK = 'data-sc-shot';

/** Same bound as the hub's write contract. */
export const MAX_TEXT = 8000;

export function requireText(value) {
  const text = String(value ?? '').trim();
  if (!text) throw new ArgumentError('--text must not be empty');
  if (text.length > MAX_TEXT) throw new ArgumentError(`--text must be at most ${MAX_TEXT} characters`);
  return text;
}

/**
 * Text read from a page, made safe to store: NUL removed (Postgres refuses it in text and jsonb), lone
 * surrogates replaced, and cut between code points so an emoji is never split in half. `max` counts UTF-16
 * units, as the contract's length bound does, so a cut text always fits it.
 */
export function clipText(value, max) {
  const s = String(value ?? '').replace(/\u0000/g, '');
  const whole = typeof s.toWellFormed === 'function' ? s.toWellFormed() : s;
  let out = '';
  for (const ch of whole) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

/**
 * Composer platforms (Facebook, Threads) submit on Enter, and how a browser turns a line break inside
 * inserted text into editor commands is not something this command can prove safe. Text with a line
 * break is refused before anything is typed.
 */
export function requireSingleLine(text) {
  if (/[\r\n\u2028\u2029]/.test(text)) throw new ArgumentError('--text must be a single line on this platform: a line break could submit the comment early');
  return text;
}

export function requireAccount(value) {
  const account = String(value ?? '').trim();
  if (!account) throw new ArgumentError('--account must name the handle the profile has to be logged in as');
  if (account.length > 100) throw new ArgumentError('--account must be at most 100 characters');
  return account;
}

/** Whitespace-, Unicode-form- and invisible-mark-insensitive form used to compare texts and names. */
export const normalizeText = (s) =>
  String(s || '')
    .normalize('NFC')
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Handles compare without case, a leading "@" or "u/", and with collapsed whitespace (display names). */
export const normalizeAccount = (s) => normalizeText(s).replace(/^(@|u\/)/i, '').toLowerCase();
export const sameAccount = (a, b) => !!a && !!b && normalizeAccount(a) === normalizeAccount(b);

/**
 * Does the shown comment hold the text that was posted? Sites truncate long comments ("See more"), so a
 * shown text that is a long enough prefix of the posted one also counts.
 */
export function textMatches(shown, posted) {
  const a = normalizeText(shown).replace(/(…|\.\.\.)\s*(See more|Xem thêm)?$|\s*(See more|Xem thêm)$/i, '').trim();
  const b = normalizeText(posted);
  if (!a || !b) return false;
  if (a === b || a.includes(b)) return true;
  return a.length >= Math.min(80, b.length) && b.startsWith(a);
}

/** Where a screenshot goes: `<dir>/<name>.png` when the agent passed a dir, else the OS temp dir. */
export function screenshotPath(site, name, dir) {
  const base = dir ? String(dir) : join(tmpdir(), 'gomfeed-writes');
  mkdirSync(base, { recursive: true, mode: 0o700 });
  return dir ? join(base, `${name}.png`) : join(base, `${site}-${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
}

/**
 * Page script: hides everything but the marked post container and a marked reply dialog (so no chats,
 * contacts, notifications or feed), and scrolls the container into view. The page screenshot has no clip,
 * so the mask is what keeps the account owner's other data out of the picture. Returns false when there is
 * no single marked container.
 */
export const maskScript = `(() => {
  const posts = document.querySelectorAll('[${POST_MARK}]');
  if (posts.length !== 1) return false;
  let style = document.getElementById('sc-shot-mask');
  if (!style) {
    style = document.createElement('style');
    style.id = 'sc-shot-mask';
    style.textContent = 'body * { visibility: hidden !important; } [${POST_MARK}], [${POST_MARK}] *, [${SHOT_MARK}], [${SHOT_MARK}] * { visibility: visible !important; }';
    document.head.appendChild(style);
  }
  posts[0].scrollIntoView({ block: 'start' });
  return true;
})()`;

export const unmaskScript = `(() => { const s = document.getElementById('sc-shot-mask'); if (s) s.remove(); return true; })()`;

/**
 * Best effort: evidence must never turn into the failure. Only the target post's container is shown; when
 * it cannot be masked no screenshot is taken at all. Returns the path, or null.
 */
export async function takeScreenshot(page, site, name, dir) {
  try {
    if (unwrap(await page.evaluate(maskScript)) !== true) return null;
    const path = screenshotPath(site, name, dir);
    await page.screenshot({ path, format: 'png' });
    return path;
  } catch {
    return null;
  } finally {
    await page.evaluate(unmaskScript).catch(() => false);
  }
}

/**
 * Put text into the marked composer. Tries the page's fillText first (CDP, verified), then the
 * execCommand('insertText') path that twitter reply uses for Draft.js/Lexical editors.
 */
export async function fillComposer(page, text) {
  const selector = `[${COMPOSER_MARK}]`;
  const attempts = [];
  if (typeof page.fillText === 'function') {
    try {
      const r = await page.fillText(selector, text);
      if (r?.verified) return { verified: true, mode: `fillText:${r.mode ?? 'unknown'}` };
      attempts.push(`fillText unverified (actual=${JSON.stringify(r?.actual ?? null)})`);
    } catch (err) {
      attempts.push(`fillText threw: ${err instanceof Error ? err.message : err}`);
    }
  }
  const r = unwrap(await page.evaluate(insertTextScript(selector, text)).catch((err) => ({ ok: false, message: String(err) })));
  if (r?.ok) return { verified: true, mode: 'execCommand' };
  attempts.push(`execCommand: ${r?.message ?? 'unverified'} (actual=${JSON.stringify(r?.actual ?? null)})`);
  throw new CommandExecutionError(`Could not verify the comment text in the composer: ${attempts.join('; ')}`);
}

export function insertTextScript(selector, text) {
  return `(async () => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return { ok: false, message: 'composer disappeared' };
    const normalize = (s) => String(s || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim();
    el.focus();
    document.execCommand('selectAll', false);
    document.execCommand('delete', false);
    if (!document.execCommand('insertText', false, ${JSON.stringify(text)})) {
      const dt = new DataTransfer();
      dt.setData('text/plain', ${JSON.stringify(text)});
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }
    await new Promise((r) => setTimeout(r, 800));
    const actual = 'value' in el ? el.value : (el.innerText || el.textContent || '');
    return { ok: normalize(actual) === normalize(${JSON.stringify(text)}), actual };
  })()`;
}

/** Best effort: empty the composer after a dry-run so no draft is left behind. */
export const clearComposerScript = `(() => {
  const el = document.querySelector('[${COMPOSER_MARK}]');
  if (!el) return false;
  const shown = () => ('value' in el ? el.value : el.innerText || el.textContent || '').trim();
  el.focus();
  if (typeof document.execCommand === 'function') {
    document.execCommand('selectAll', false);
    document.execCommand('delete', false);
  }
  // Last resort when the editor ignored the delete: the page is left right after a dry-run anyway.
  if (shown() !== '') {
    if ('value' in el) el.value = '';
    else el.textContent = '';
  }
  el.removeAttribute('${COMPOSER_MARK}');
  return shown() === '';
})()`;

/**
 * Runs a page script that reports `{ state: 'ready', ... }` until it does. A read error or a page still
 * loading after `rounds` throws: callers must never take a partial page for a complete one.
 */
export async function readyState(page, script, rounds = 4, intervalMs = 500) {
  const last = await pollState(page, script, rounds, intervalMs);
  if (last?.state !== 'ready') throw new CommandExecutionError(`The page did not settle (state: ${last?.state ?? 'no answer'})`);
  return last;
}

/** Poll a page script until it reports a state other than 'loading', or give up after `rounds`. */
export async function pollState(page, script, rounds = 20, intervalMs = 500) {
  let last = null;
  for (let i = 0; i < rounds; i++) {
    last = unwrap(await page.evaluate(script).catch(() => null)) ?? last;
    if (last && last.state !== 'loading') return last;
    await pause(page, intervalMs / 1000);
  }
  return last ?? { state: 'loading' };
}

/** The marker path the agent passed; required whenever the command may submit. */
export function requireArmedFile(kwargs) {
  const file = String(kwargs['armed-file'] ?? '').trim();
  if (!file) throw new ArgumentError('--armed-file is required with --execute: it marks the moment the comment may go out');
  return file;
}

/**
 * The single submit. Checks that the page can run a script exactly once (`evaluateOnce`; plain `evaluate`
 * may be replayed after a navigation and is never used for a write), writes the armed marker, then runs
 * the script. Failing before the marker is "not posted"; from the marker on, every failure is unknown.
 */
export async function armedSubmit(page, armedFile, script) {
  if (typeof page.evaluateOnce !== 'function') {
    throw scError('UPSTREAM_BROKEN', 'This page cannot run a script exactly once (no evaluateOnce); refusing to submit');
  }
  try {
    writeFileSync(armedFile, `${new Date().toISOString()}\n`, { flag: 'wx', mode: 0o600 });
  } catch (err) {
    throw scError('UPSTREAM_BROKEN', `Could not write the armed marker ${armedFile}: ${err instanceof Error ? err.message : err}`);
  }
  try {
    return unwrap(await page.evaluateOnce(script));
  } catch (err) {
    throw maybePosted(err);
  }
}

/** Keeps every item seen across rounds of a virtualized or paged list, keyed by `key`. */
export function mergeInto(map, items, key) {
  for (const item of items ?? []) {
    const k = key(item);
    if (k && !map.has(k)) map.set(k, item);
  }
  return map;
}

/** Starts capturing responses matching `pattern`; false when the bridge cannot capture. */
export async function startCapture(page, pattern) {
  if (typeof page.startNetworkCapture !== 'function') return false;
  try {
    return (await page.startNetworkCapture(pattern)) !== false;
  } catch {
    return false;
  }
}

/** Captured entries with a string response body; [] when capture is unavailable. */
export async function readCapture(page) {
  if (typeof page.readNetworkCapture !== 'function') return [];
  try {
    const entries = await page.readNetworkCapture({ retainIncomplete: false });
    return Array.isArray(entries) ? entries.filter((e) => e && typeof e === 'object') : [];
  } catch {
    return [];
  }
}

/** Polls `find` (returns a value or null) until it yields, for at most `rounds`. */
export async function waitFor(find, rounds = 20, intervalMs = 500) {
  for (let i = 0; i < rounds; i++) {
    const found = await find().catch(() => null);
    if (found) return found;
    await sleep(intervalMs);
  }
  return null;
}

/** Exit codes: 77 = no permission (login), 1 = generic. The agent reads the `SC_` code, not the exit. */
const EXIT_FOR = { NEED_LOGIN: 77, FORBIDDEN: 77, CHECKPOINT: 77 };

/** A failure the agent maps to the shared ErrorCode `code`. */
export const scError = (code, message, hint) => new CliError(`SC_${code}`, message, hint, EXIT_FOR[code] ?? 1);

const isScError = (err) => err instanceof Error && typeof err.code === 'string' && err.code.startsWith('SC_');

/** Maps whatever a step threw to an SC_ error; nothing has been submitted when this is used. */
export function notPosted(err) {
  if (isScError(err)) return err;
  const message = err instanceof Error ? err.message : String(err);
  if (/checkpoint/i.test(message)) return scError('CHECKPOINT', message);
  if (err instanceof AuthRequiredError) return scError('NEED_LOGIN', message, err.hint);
  if (err instanceof EmptyResultError) return scError('NOT_FOUND', message, err.hint);
  if (err instanceof ArgumentError) return scError('BAD_INPUT', message, err.hint);
  return scError('UPSTREAM_BROKEN', message);
}

/** After the submit, any failure means the comment may be live: never report it as "not posted". */
export function maybePosted(err) {
  const message = err instanceof Error ? err.message : String(err);
  return scError('WRITE_UNKNOWN', `failed after submitting; the comment may be live: ${message}`);
}

/** Runs a pre-submit step and rethrows its failure as a definite "not posted" SC_ error. */
export async function beforeSubmit(step) {
  try {
    return await step();
  } catch (err) {
    throw notPosted(err);
  }
}

/** The common shape of a comment command's arguments; `execute` arrives as a boolean. */
export const COMMENT_ARGS = [
  { name: 'url', type: 'string', required: true, help: 'Post URL' },
  { name: 'text', type: 'string', required: true, help: 'Comment text' },
  { name: 'account', type: 'string', required: true, help: 'Handle the profile must be logged in as' },
  { name: 'execute', type: 'boolean', default: false, help: 'Actually submit the comment (default: dry-run, never submits)' },
  { name: 'armed-file', type: 'string', help: 'File created right before the submit (required with --execute); must not exist yet' },
  { name: 'screenshot-dir', type: 'string', help: 'Where to save before/after screenshots (default: OS temp dir)' },
];

export const FIND_ARGS = [
  { name: 'url', type: 'string', required: true, help: 'Post URL' },
  { name: 'text', type: 'string', required: true, help: 'Comment text to look for' },
  { name: 'account', type: 'string', required: true, help: 'Handle whose comment is looked for' },
  { name: 'screenshot-dir', type: 'string', help: 'Where to save a screenshot (default: OS temp dir)' },
];

/** Arguments of `<site> comment-replies`: reads the replies under one of the account's comments. */
export const REPLY_ARGS = [
  { name: 'url', type: 'string', required: true, help: 'Post URL the comment is under' },
  { name: 'comment-url', type: 'string', required: true, help: 'URL that opens the comment itself' },
  { name: 'text', type: 'string', required: true, help: 'Text of the comment (never reported as a reply)' },
  { name: 'account', type: 'string', required: true, help: 'Handle the profile must be logged in as; its own replies are left out' },
];

export const POST_COLUMNS = ['status', 'post_url', 'account', 'comment_url', 'fill_mode', 'screenshots', 'elapsed_ms'];
export const FIND_COLUMNS = ['found', 'comment_url', 'account', 'post_url'];
/** One row: `replies` is the list itself, so it stays in the row whatever the output format keeps. */
export const REPLY_COLUMNS = ['state', 'complete', 'replies'];

/** The command host coerces "true"/"1"; anything else (including absent) is a dry-run. */
export const isExecute = (v) => v === true || v === 'true' || v === 1 || v === '1';
