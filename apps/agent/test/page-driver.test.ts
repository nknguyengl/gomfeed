// Runs the page driver against a real Chrome (headless) on local pages only. Skipped when this machine has
// no Google Chrome; CI runners have one.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright-core';
import { findChrome } from '../src/browser/chrome.ts';
import { createPageDriver, type CommandPage } from '../src/browser/page-driver.ts';
import { tempDir } from './helpers.ts';

const chromePath = findChrome({ platform: process.platform, env: process.env, home: homedir() });

const PAGES: Record<string, string> = {
  '/': `<!doctype html><title>home</title>
    <input id="name" value="old">
    <div id="box" contenteditable="true">old text</div>
    <div id="target" style="width:50px;height:50px" onmouseenter="this.dataset.hovered='yes'">hover me</div>
    <p id="plain">not editable</p>
    <button id="btn" onclick="this.dataset.clicked='yes'">go</button>
    <div style="height:5000px"></div>
    <script>setTimeout(() => { const p = document.createElement('p'); p.id = 'late'; document.body.append(p); }, 200);</script>`,
  '/api/data': '{"answer":42}',
};

describe.skipIf(!chromePath)('page driver on a real Chrome', () => {
  let server: Server;
  let base: string;
  let browser: Browser;
  let tab: Page;
  let page: CommandPage;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const body = PAGES[req.url ?? ''] ?? 'missing';
      res.writeHead(PAGES[req.url ?? ''] ? 200 : 404, {
        'content-type': req.url?.startsWith('/api') ? 'application/json' : 'text/html',
        'set-cookie': 'session_id=s3cret; Path=/',
      });
      res.end(body);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await chromium.launch({ executablePath: chromePath!, headless: true });
    tab = await browser.newPage();
    page = createPageDriver(tab);
    // A cold Chrome start on a hosted runner can take longer than the default hook timeout.
  }, 60_000);

  // Closing Chrome on a hosted runner can also outlast the default hook timeout.
  afterAll(async () => {
    await browser?.close();
    await new Promise((r) => server?.close(r));
  }, 30_000);

  it('navigates, waits for the DOM to settle, and reports the URL', async () => {
    await page.goto(`${base}/`, { settleMs: 1500 });
    expect(await page.getCurrentUrl()).toBe(`${base}/`);
    // The element the page adds after 200 ms is there: the settle wait outlasted it.
    expect(await page.evaluate('!!document.getElementById("late")')).toBe(true);
  });

  it('evaluates expressions and awaits promises, once or not', async () => {
    expect(await page.evaluate('document.title')).toBe('home');
    expect(await page.evaluate('(async () => { await new Promise((r) => setTimeout(r, 20)); return { n: 1, list: [1, 2] }; })()')).toEqual({ n: 1, list: [1, 2] });
    expect(await page.evaluateOnce('window.__count = (window.__count || 0) + 1')).toBe(1);
    expect(await page.evaluate('window.__count')).toBe(1);
    await expect(page.evaluate('(() => { throw new Error("boom"); })()')).rejects.toThrow(/boom/);
    // Function sources are called, as the commands expect.
    expect(await page.evaluate('async () => { return document.title; }')).toBe('home');
    expect(await page.evaluate('function () { return 7; }')).toBe(7);
  });

  it('hovers and clicks elements, and fails fast on a missing one', async () => {
    await page.hover('#target');
    expect(await page.evaluate('document.getElementById("target").dataset.hovered')).toBe('yes');
    await page.click('#btn');
    expect(await page.evaluate('document.getElementById("btn").dataset.clicked')).toBe('yes');
    const started = Date.now();
    await expect(page.hover('#nope')).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(6_000);
  });

  it('replaces the text of inputs and contenteditables with real text input, and verifies it', async () => {
    expect(await page.fillText('#name', 'xin chào')).toMatchObject({ filled: true, verified: true, mode: 'input', actual: 'xin chào' });
    expect(await page.fillText('#box', 'hello 👋 world')).toMatchObject({ verified: true, mode: 'contenteditable' });
    expect(await page.evaluate('document.getElementById("box").innerText')).toBe('hello 👋 world');
    await expect(page.fillText('#plain', 'x')).rejects.toThrow(/not a fillable/);
    await expect(page.fillText('#missing', 'x')).rejects.toThrow(/not a fillable/);
  });

  it('captures the bodies of matching responses only, then drains them', async () => {
    expect(await page.startNetworkCapture('/api/')).toBe(true);
    await page.evaluate(`Promise.all([fetch('/api/data').then((r) => r.text()), fetch('/missing').then((r) => r.text())])`);
    const entries = await page.readNetworkCapture({ retainIncomplete: false });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ url: `${base}/api/data`, method: 'GET', responseStatus: 200, responsePreview: '{"answer":42}', responseBodyTruncated: false });
    expect(await page.readNetworkCapture()).toEqual([]);
  });

  it('returns the cookies of a domain', async () => {
    const cookies = await page.getCookies({ domain: '127.0.0.1' });
    expect(cookies).toContainEqual(expect.objectContaining({ name: 'session_id', value: 's3cret', domain: '127.0.0.1' }));
    expect(await page.getCookies({ domain: 'facebook.com' })).toEqual([]);
    expect(await page.getCookies({ url: `${base}/` })).toContainEqual(expect.objectContaining({ name: 'session_id' }));
  });

  it('scrolls, waits and saves a screenshot', async () => {
    await page.scroll('down', 700);
    expect(await page.evaluate('window.scrollY')).toBe(700);
    const started = Date.now();
    await page.wait(0.2);
    expect(Date.now() - started).toBeGreaterThanOrEqual(190);
    const { dir, cleanup } = tempDir();
    try {
      const path = join(dir, 'shot.png');
      expect(await page.screenshot({ path, format: 'png' })).toBe(path);
      expect(existsSync(path)).toBe(true);
      expect(readFileSync(path).subarray(1, 4).toString()).toBe('PNG');
    } finally {
      cleanup();
    }
  });
});
