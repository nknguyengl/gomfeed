// A fake page for the commands that call a site's JSON API from the logged-in page: evaluate() runs the
// script in a jsdom window whose fetch() answers from `routes`. Nothing here touches a browser or network.
import { JSDOM } from 'jsdom';

/** Calls a function source, as the agent's page driver does (its wrapForEval). */
const wrap = (script) => {
  const code = script.trim();
  if (/^\([\s\S]*\)\s*\(.*\)\s*$/.test(code)) return code;
  if (/^(async\s+)?(\([^)]*\)|[A-Za-z_]\w*)\s*=>/.test(code) || /^(async\s+)?function[\s(]/.test(code)) return `(${code})()`;
  return code;
};

/** A fetch Response, enough for the commands: ok, status, url, headers.get, text, json. */
export function response(body, { status = 200, type = 'application/json', url = '' } = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, url, headers: { get: (k) => (k.toLowerCase() === 'content-type' ? type : null) }, text: async () => text, json: async () => JSON.parse(text) };
}

/**
 * `routes`: [matcher, handler] pairs; the first whose matcher (substring or RegExp) matches the URL answers
 * with `handler(url, init)`. Unmatched URLs answer 404. `calls.fetch` records every request.
 */
export function apiPage({ url = 'https://x.com/home', html = '<!doctype html><body></body>', routes = [], cookies = [] } = {}) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  const calls = { goto: [], fetch: [], submits: 0 };
  dom.window.fetch = async (input, init = {}) => {
    const u = String(input);
    calls.fetch.push({ url: u, method: init.method ?? 'GET', body: init.body });
    for (const [match, handler] of routes) {
      if (typeof match === 'string' ? u.includes(match) : match.test(u)) return handler(u, init);
    }
    return response({ error: 'not found' }, { status: 404 });
  };
  return {
    calls,
    dom,
    goto: async (to) => void calls.goto.push(to),
    evaluate: async (script) => dom.window.eval(wrap(script)),
    evaluateOnce: async (script) => {
      calls.submits++;
      return dom.window.eval(wrap(script));
    },
    getCookies: async () => cookies,
    wait: async () => undefined,
  };
}
