// The browser half of a read: Camoufox opens TikTok's search page and keeps the answer the page loads itself.
import fs from 'node:fs';
import path from 'node:path';
import { launchOptions, NewBrowser } from 'camoufox-js';
import { firefox, type BrowserContext } from 'playwright-core';
import { parseApi, searchHasMore, searchVideos, wantsMorePages, type Video } from './parse.ts';

export const ORIGIN = 'https://www.tiktok.com';
const SEARCH_API = '/api/search/item/full/';

/**
 * Firefox proxy preferences for a SOCKS5 proxy at `address` (an IP: Firefox does not resolve the
 * compose name of the proxy). Playwright's own proxy option is not used: with it Firefox resolves
 * target names itself, which fails on the internal network and would leak DNS anywhere else.
 */
export function proxyPrefs(address: string, port: number): Record<string, string | number | boolean> {
  return {
    'network.proxy.type': 1,
    'network.proxy.socks': address,
    'network.proxy.socks_port': port,
    'network.proxy.socks_version': 5,
    'network.proxy.socks_remote_dns': true,
    'network.proxy.no_proxies_on': '',
  };
}

type Options = Record<string, unknown> & { firefoxUserPrefs?: Record<string, unknown> };

/**
 * The browser's launch options. The fingerprint and its seeds are generated once and saved in the
 * profile, so every read looks like the same machine; only the proxy address is refreshed, since it
 * changes when the proxy container is recreated.
 */
async function browserOptions(profile: string, prefs: Record<string, unknown>): Promise<Options> {
  const saved = path.join(profile, 'launch-options.json');
  if (fs.existsSync(saved)) {
    const options = JSON.parse(fs.readFileSync(saved, 'utf8')) as Options;
    return { ...options, firefoxUserPrefs: { ...options.firefoxUserPrefs, ...prefs } };
  }
  const options = (await launchOptions({
    headless: true,
    main_world_eval: true,
    block_webrtc: true,
    os: 'windows',
    locale: 'vi-VN',
    // No add-on downloads at run time; the GeoIP database is not shipped (the zone is set below).
    exclude_addons: ['UBO' as never],
    firefox_user_prefs: prefs,
    i_know_what_im_doing: true,
  })) as Options;
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(saved, JSON.stringify(options), { mode: 0o600 });
  return options;
}

/** Opens the persistent browser profile. The time zone is a context option: Camoufox's own `timezone` key has no effect. */
export async function openBrowser(profile: string, prefs: Record<string, unknown>): Promise<BrowserContext> {
  const options = await browserOptions(profile, prefs);
  return (await NewBrowser(firefox, true, { ...options, timezoneId: 'Asia/Ho_Chi_Minh' }, path.join(profile, 'data'))) as BrowserContext;
}

/**
 * Puts the cookie file's pairs into the profile when the file changed since the last load, so the
 * cookies TikTok refreshes in the profile are kept between reads. They get an expiry: session
 * cookies would be dropped when the browser closes.
 */
export async function loadCookies(context: BrowserContext, profile: string, pairs: readonly { name: string; value: string }[], hash: string): Promise<boolean> {
  const marker = path.join(profile, 'cookie.sha256');
  const known = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '';
  const present = (await context.cookies(ORIGIN)).some((c) => c.name === 'sessionid');
  if (known === hash && present) return false;
  const expires = Math.floor(Date.now() / 1000) + 180 * 86_400;
  await context.addCookies(pairs.map((c) => ({ ...c, domain: '.tiktok.com', path: '/', secure: true, expires })));
  fs.writeFileSync(marker, hash, { mode: 0o600 });
  return true;
}

/** How long a scroll waits for the result page it should bring. */
const NEXT_PAGE_WAIT_MS = 6000;

/**
 * Opens `/explore`, then the keyword's search page, and returns the videos of the answers it loads:
 * the first page, then the further pages the page itself asks for while it is scrolled down (the
 * search API's requests are signed, so they cannot be asked for directly). Scrolling stops as
 * `wantsMorePages` says, by `until` (epoch ms) at the latest. A later page that does not come or
 * comes unusable ends the scrolling; the videos found so far are kept.
 */
export async function findVideos(context: BrowserContext, keyword: string, until: number): Promise<{ videos: Video[]; pages: number }> {
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/explore`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
  await page.waitForTimeout(5000);
  const url = new URL('/search/video', ORIGIN);
  url.searchParams.set('q', keyword);
  let offset = -1;
  const answer = (timeout: number) =>
    page.waitForResponse(
      (r) => {
        const u = new URL(r.url());
        return u.origin === ORIGIN && u.pathname === SEARCH_API && u.searchParams.get('keyword') === keyword && Number(u.searchParams.get('offset') ?? 0) > offset;
      },
      { timeout },
    );
  const [first] = await Promise.all([answer(25_000), page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 25_000 })]);
  let data = parseApi(first.status(), await first.text());
  const videos = searchVideos(data);
  let pages = 1;
  offset = Number(new URL(first.url()).searchParams.get('offset') ?? 0);
  while (wantsMorePages({ pages, videos, hasMore: searchHasMore(data), now: new Date(), until })) {
    try {
      const [next] = await Promise.all([
        answer(Math.min(NEXT_PAGE_WAIT_MS, Math.max(1, until - Date.now()))),
        (async () => {
          await page.mouse.move(700, 500);
          await page.mouse.wheel(0, 6000);
          await page.keyboard.press('End');
        })(),
      ]);
      offset = Number(new URL(next.url()).searchParams.get('offset') ?? 0);
      data = parseApi(next.status(), await next.text());
    } catch {
      break;
    }
    videos.push(...searchVideos(data));
    pages++;
  }
  return { videos, pages };
}
