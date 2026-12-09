// Shared by the plugin DOM tests: fixtures, a jsdom page and a fake page whose evaluate() runs
// inside the fixture window. Nothing here touches a browser.
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

export const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

/** jsdom has no layout: treat elements inside [hidden] as invisible, everything else as visible. */
export function makeDom(html, url, { profileUrl = 'https://www.facebook.com/alice.tran' } = {}) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  dom.window.HTMLElement.prototype.getClientRects = function () {
    return this.closest('[hidden]') ? [] : [{}];
  };
  dom.window.HTMLElement.prototype.scrollIntoView = function () {};
  // Where /profile.php?id=<uid> lands: the username lookup of the logged-in Facebook account.
  dom.window.fetch = async () => (profileUrl ? { ok: true, status: 200, url: profileUrl } : { ok: false, status: 500, url: '' });
  return dom;
}

/**
 * A fake page. `submits` counts evaluateOnce calls and Enter presses: the only ways to post. Each
 * screenshot records whether only the post container was left visible.
 */
export function fakePage(dom, { capture = [], cookies = [{ name: 'c_user', value: '100001' }] } = {}) {
  const calls = { goto: [], fill: [], screenshot: [], masked: [], submits: 0, enter: 0 };
  const doc = dom.window.document;
  return {
    calls,
    goto: async (url) => {
      calls.goto.push(url);
    },
    evaluate: async (script) => dom.window.eval(script),
    evaluateOnce: async (script) => {
      calls.submits++;
      return dom.window.eval(script);
    },
    pressKey: async (key) => {
      if (key === 'Enter') calls.enter++;
    },
    fillText: async (selector, text) => {
      calls.fill.push(selector);
      const el = doc.querySelector(selector);
      if (!el) throw new Error('no element');
      el.textContent = text;
      return { filled: true, verified: true, actual: el.textContent, mode: 'contenteditable' };
    },
    screenshot: async ({ path }) => {
      calls.screenshot.push(path);
      calls.masked.push(!!doc.getElementById('sc-shot-mask') && doc.querySelectorAll('[data-sc-post]').length === 1);
      return path;
    },
    getCookies: async () => cookies,
    startNetworkCapture: async () => true,
    readNetworkCapture: async () => capture,
    scroll: async () => undefined,
    wait: async () => undefined,
  };
}

export const rejection = async (promise) => {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('expected a rejection');
};
