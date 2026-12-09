// One read, run as its own process group by `server.ts`, which kills the group when the read overruns.
// Usage: node src/read-run.ts <keyword>   (settings come from the server's environment)
// Prints one JSON line on stdout: { ok: true, items, warnings, videos, pages, read } or { ok: false, code }.
// Nothing it prints or logs carries a cookie value.
import { createHash } from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import type { BrowserContext } from 'playwright-core';
import { commentReader } from './comments.ts';
import { parseCookieFile, pickVideos, ReadError, redact } from './parse.ts';
import { findVideos, loadCookies, openBrowser, ORIGIN, proxyPrefs } from './search-page.ts';

const keyword = process.argv[2] ?? '';
const proxy = process.env.TIKTOK_PROXY ?? '';
const cookieFile = process.env.TIKTOK_COOKIE_FILE ?? '';
const profile = process.env.TIKTOK_PROFILE_DIR ?? '/profile';
const deadline = Number(process.env.TIKTOK_READ_DEADLINE ?? Date.now() + 85_000);
/** The part of the read kept for the comments once the search stops scrolling. */
const COMMENTS_SHARE_MS = 35_000;

let secrets: string[] = [];
const print = (result: object) => process.stdout.write(`${JSON.stringify(result)}\n`);

async function run(): Promise<void> {
  let pairs;
  try {
    pairs = parseCookieFile(fs.readFileSync(cookieFile, 'utf8'));
  } catch {
    throw new ReadError('NEED_LOGIN', 'the cookie file cannot be read');
  }
  secrets = pairs.map((p) => p.value);
  if (!pairs.some((p) => p.name === 'sessionid')) throw new ReadError('NEED_LOGIN', 'the cookie file has no sessionid');
  const hash = createHash('sha256').update(JSON.stringify(pairs)).digest('hex');

  const proxyUrl = new URL(proxy);
  const address = (await dns.lookup(proxyUrl.hostname)).address;
  let context: BrowserContext | undefined;
  let videos;
  try {
    context = await openBrowser(profile, proxyPrefs(address, Number(proxyUrl.port)));
    await loadCookies(context, profile, pairs, hash);
    // The comments of up to MAX_VIDEOS videos need about 30 s; the search takes what is left before that.
    const found = await findVideos(context, keyword, deadline - COMMENTS_SHARE_MS);
    // TikTok still answers a search without a session; a lost session shows only here.
    if (!(await context.cookies(ORIGIN)).some((c) => c.name === 'sessionid')) throw new ReadError('NEED_LOGIN', 'TikTok dropped the session');
    videos = { found: found.videos.length, pages: found.pages, picked: pickVideos(found.videos, new Date()) };
  } finally {
    await context?.close().catch(() => {});
  }
  const cookieHeader = pairs.map((p) => `${p.name}=${p.value}`).join('; ');
  const comments = await commentReader(proxy, profile).read(videos.picked, cookieHeader, deadline - 3000);
  // Every comment page failing is TikTok refusing the reader, not a quiet keyword.
  if (comments.tried > 0 && comments.failed === comments.tried) throw new ReadError('UPSTREAM', `all ${comments.tried} comment pages failed`);
  print({ ok: true, items: comments.items, warnings: comments.warnings, videos: videos.found, pages: videos.pages, read: videos.picked.length });
}

try {
  await run();
} catch (err) {
  const code = err instanceof ReadError ? err.code : 'UPSTREAM';
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`${redact(`read failed (${code}): ${message}`, secrets).slice(0, 500)}\n`);
  print({ ok: false, code });
}
// The browser and HTTP client may keep handles open; the result is out.
process.exit(0);
