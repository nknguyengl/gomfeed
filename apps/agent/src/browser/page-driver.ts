// The page object the browser commands receive: a Playwright page behind the small API they were written
// against (goto, evaluate, evaluateOnce, hover, cookies, network capture, fillText, screenshot, ...).
import type { Page, Response } from 'playwright-core';

export interface GotoOptions {
  /** Upper bound on the wait for the DOM to go quiet after the load (default 1000 ms). */
  settleMs?: number;
  /** `none` skips the settle wait; anything else waits for it. */
  waitUntil?: string;
}

export interface CaptureEntry {
  url: string;
  method: string;
  responseStatus: number;
  responseContentType: string;
  /** The response body as text, cut at `CAPTURE_BODY_LIMIT`; absent when the body could not be read. */
  responsePreview?: string;
  responseBodyFullSize?: number;
  responseBodyTruncated?: boolean;
}

export interface FillResult {
  filled: boolean;
  verified: boolean;
  expected: string;
  actual: string;
  mode?: string;
}

export interface Cookie {
  name: string;
  value: string;
  domain: string;
  path: string;
}

export interface CommandPage {
  goto(url: string, opts?: GotoOptions): Promise<void>;
  evaluate(script: string): Promise<unknown>;
  /** Runs the script exactly once: never retried, so a write it performs happens at most once. */
  evaluateOnce(script: string): Promise<unknown>;
  hover(selector: string): Promise<void>;
  getCookies(opts?: { domain?: string; url?: string }): Promise<Cookie[]>;
  startNetworkCapture(pattern?: string): Promise<boolean>;
  readNetworkCapture(opts?: { retainIncomplete?: boolean }): Promise<CaptureEntry[]>;
  fillText(selector: string, text: string): Promise<FillResult>;
  pressKey(key: string): Promise<void>;
  click(selector: string): Promise<void>;
  screenshot(opts: { path: string; format?: string }): Promise<string>;
  wait(seconds: number): Promise<void>;
  scroll(direction?: 'up' | 'down' | 'left' | 'right', amount?: number): Promise<void>;
  getCurrentUrl(): Promise<string | null>;
}

export const CAPTURE_BODY_LIMIT = 4 * 1024 * 1024;
const LOAD_TIMEOUT_MS = 30_000;
const HOVER_TIMEOUT_MS = 3_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Resolves once the DOM has had no mutation for `quietMs`, or after `maxMs` at the latest. */
export const domQuietScript = (maxMs: number, quietMs: number) => `new Promise((resolve) => {
  if (!document.body) { setTimeout(() => resolve('nobody'), ${maxMs}); return; }
  let quiet = null;
  const done = (why) => { clearTimeout(quiet); clearTimeout(cap); obs.disconnect(); resolve(why); };
  const reset = () => { clearTimeout(quiet); quiet = setTimeout(() => done('quiet'), ${quietMs}); };
  const obs = new MutationObserver(reset);
  obs.observe(document.body, { childList: true, subtree: true, attributes: true });
  reset();
  const cap = setTimeout(() => done('capped'), ${maxMs});
})`;

const focusScript = (selector: string) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return { ok: false, reason: 'missing' };
  el.scrollIntoView({ block: 'center' });
  el.focus();
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    el.select();
    return { ok: true, mode: 'input' };
  }
  if (el.isContentEditable) {
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return { ok: true, mode: 'contenteditable' };
  }
  return { ok: false, reason: 'not editable' };
})()`;

const readTextScript = (selector: string) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return null;
  return 'value' in el && typeof el.value === 'string' ? el.value : el.innerText ?? el.textContent ?? '';
})()`;

/**
 * The expression a script string evaluates to. A function source (`() => ...`, `async function ...`) is
 * called, as the commands were written to expect; anything else is evaluated as written.
 */
export function wrapForEval(script: string): string {
  const code = script.trim();
  if (!code) return 'undefined';
  if (/^\([\s\S]*\)\s*\(.*\)\s*$/.test(code)) return code;
  if (/^(async\s+)?(\([^)]*\)|[A-Za-z_]\w*)\s*=>/.test(code)) return `(${code})()`;
  if (/^(async\s+)?function[\s(]/.test(code)) return `(${code})()`;
  return code;
}

const normalize = (s: string) => s.replace(/ /g, ' ').replace(/\s+/g, ' ').trim();

export function createPageDriver(page: Page): CommandPage {
  let capturePattern: string | null = null;
  let entries: CaptureEntry[] = [];
  const pendingBodies = new Set<Promise<void>>();

  const onResponse = (res: Response) => {
    if (capturePattern === null) return;
    const url = res.url();
    if (capturePattern && !url.includes(capturePattern)) return;
    const req = res.request();
    const entry: CaptureEntry = {
      url,
      method: req.method(),
      responseStatus: res.status(),
      responseContentType: res.headers()['content-type'] ?? '',
    };
    entries.push(entry);
    const body = res
      .text()
      .then((text) => {
        entry.responseBodyFullSize = text.length;
        entry.responseBodyTruncated = text.length > CAPTURE_BODY_LIMIT;
        entry.responsePreview = entry.responseBodyTruncated ? text.slice(0, CAPTURE_BODY_LIMIT) : text;
      })
      .catch(() => {
        // Redirects and some resource types have no readable body.
      })
      .finally(() => pendingBodies.delete(body));
    pendingBodies.add(body);
  };

  const evaluate = (script: string) => page.evaluate(wrapForEval(script));

  return {
    async goto(url, opts = {}) {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: LOAD_TIMEOUT_MS });
      // A page whose load event never fires (long-polling, a stuck resource) is still usable.
      await page.waitForLoadState('load', { timeout: LOAD_TIMEOUT_MS }).catch(() => {});
      if (opts.waitUntil === 'none') return;
      const maxMs = opts.settleMs ?? 1_000;
      await evaluate(domQuietScript(maxMs, Math.min(500, maxMs))).catch(() => sleep(maxMs));
    },
    evaluate,
    evaluateOnce: evaluate,
    async hover(selector) {
      await page.hover(selector, { timeout: HOVER_TIMEOUT_MS });
    },
    async getCookies(opts = {}) {
      const all = await page.context().cookies();
      const host = opts.url ? new URL(opts.url).hostname : opts.domain;
      const want = host?.replace(/^\./, '').toLowerCase();
      return all
        .filter((c) => {
          if (!want) return true;
          const have = c.domain.replace(/^\./, '').toLowerCase();
          return have === want || have.endsWith(`.${want}`) || want.endsWith(`.${have}`);
        })
        .map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path }));
    },
    async startNetworkCapture(pattern = '') {
      if (capturePattern === null) {
        entries = [];
        page.on('response', onResponse);
      }
      capturePattern = pattern;
      return true;
    },
    async readNetworkCapture(opts = {}) {
      if (!opts.retainIncomplete) await Promise.all([...pendingBodies]);
      const out = entries.map((e) => ({ ...e }));
      entries = opts.retainIncomplete ? entries.filter((e) => e.responsePreview === undefined) : [];
      return out;
    },
    async fillText(selector, text) {
      const focus = (await evaluate(focusScript(selector))) as { ok: boolean; mode?: string; reason?: string };
      if (!focus?.ok) throw new Error(`Target "${selector}" is not a fillable element (${focus?.reason ?? 'unknown'})`);
      // CDP Input.insertText: the editor sees a real text input, as typed by the member.
      await page.keyboard.insertText(text);
      const actual = String((await evaluate(readTextScript(selector))) ?? '');
      return { filled: true, verified: normalize(actual) === normalize(text), expected: text, actual, mode: focus.mode };
    },
    async pressKey(key) {
      await page.keyboard.press(key);
    },
    async click(selector) {
      await page.click(selector, { timeout: HOVER_TIMEOUT_MS * 3 });
    },
    async screenshot({ path }) {
      await page.screenshot({ path, type: 'png' });
      return path;
    },
    async wait(seconds) {
      const ms = seconds * 1000;
      if (seconds >= 1) {
        const settled = await evaluate(domQuietScript(ms, Math.min(500, ms))).then(
          () => true,
          () => false,
        );
        if (settled) return;
      }
      await sleep(ms);
    },
    async scroll(direction = 'down', amount = 500) {
      const dx = direction === 'left' ? -amount : direction === 'right' ? amount : 0;
      const dy = direction === 'up' ? -amount : direction === 'down' ? amount : 0;
      await evaluate(`window.scrollBy(${dx}, ${dy})`);
    },
    async getCurrentUrl() {
      return page.url() || null;
    },
  };
}
