// The HTTP half of a read: the first page of a video's comments, through the same SOCKS proxy.
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Impit } from 'impit';
import { commentItems, commentList, parseApi, ReadError, type Item, type Video } from './parse.ts';
import { ORIGIN } from './search-page.ts';

/** A device id generated once and kept in the profile, like a browser's. */
function deviceId(profile: string): string {
  const file = path.join(profile, 'device-id');
  if (!fs.existsSync(file)) fs.writeFileSync(file, `7${Array.from({ length: 18 }, () => randomInt(10)).join('')}`, { mode: 0o600 });
  return fs.readFileSync(file, 'utf8').trim();
}

const REQUEST_TIMEOUT_MS = 15_000;

export interface CommentReader {
  /**
   * The items of each video's first comment page, one video at a time; a failed video goes to
   * `warnings` and counts in `failed`. No request runs past `deadline`.
   */
  read(videos: readonly Video[], cookieHeader: string, deadline: number): Promise<{ items: Item[]; warnings: string[]; tried: number; failed: number }>;
}

/**
 * Comments over plain HTTP with a Firefox TLS fingerprint. Every request goes through `proxy`
 * (`socks5h://`, so names resolve at the exit node); there is no other client. TikTok answers the
 * comment list without a session; the cookie is sent only when it refuses one without it.
 */
export function commentReader(proxy: string, profile: string): CommentReader {
  // HTTP/3 would leave over UDP, which a SOCKS proxy does not carry: it stays off, whatever the default.
  const http = new Impit({ proxyUrl: proxy, browser: 'firefox', timeout: REQUEST_TIMEOUT_MS, http3: false });
  const page = async (videoId: string, cookieHeader: string | null, deadline: number): Promise<Record<string, unknown>[]> => {
    const timeout = Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now());
    if (timeout < 1000) throw new ReadError('TIMEOUT', 'no time left for the request');
    const query = new URLSearchParams({
      aid: '1988',
      app_language: 'vi-VN',
      app_name: 'tiktok_web',
      aweme_id: videoId,
      browser_language: 'vi-VN',
      browser_name: 'Mozilla',
      browser_online: 'true',
      browser_platform: 'Win32',
      browser_version: '5.0 (Windows)',
      channel: 'tiktok_web',
      cookie_enabled: 'true',
      count: '50',
      cursor: '0',
      device_id: deviceId(profile),
      os: 'windows',
      region: 'VN',
      screen_height: '1080',
      screen_width: '1920',
    });
    const headers: Record<string, string> = { referer: `${ORIGIN}/` };
    if (cookieHeader) headers.cookie = cookieHeader;
    const response = await http.fetch(`${ORIGIN}/api/comment/list/?${query}`, { headers, timeout });
    return commentList(parseApi(response.status, await response.text()));
  };
  return {
    async read(videos, cookieHeader, deadline) {
      const items: Item[] = [];
      const warnings: string[] = [];
      let tried = 0;
      let failed = 0;
      for (const [i, video] of videos.entries()) {
        if (Date.now() > deadline) {
          warnings.push(`${videos.length - i} videos not read: out of time`);
          break;
        }
        if (i > 0) await sleep(800 + randomInt(1200));
        tried++;
        try {
          let comments: Record<string, unknown>[];
          try {
            comments = await page(video.id, null, deadline);
          } catch (err) {
            if (!(err instanceof ReadError) || err.code === 'TIMEOUT' || !cookieHeader) throw err;
            comments = await page(video.id, cookieHeader, deadline);
          }
          items.push(...commentItems(video, comments));
        } catch (err) {
          failed++;
          warnings.push(`video ${video.id}: ${err instanceof ReadError ? err.code : 'request failed'}`);
        }
      }
      return { items, warnings, tried, failed };
    },
  };
}
