// What runs inside the RSSHub worker process: lazy library setup, the hub's routes, error mapping.
import type { ErrorCode } from '@gomfeed/contracts';
import { Agent, fetch as undiciFetch } from 'undici';
import type { DataItem } from '../domain/item-mapping.ts';
import {
  FORUM_NAMESPACE,
  forumFeedUrl,
  forumHost,
  isAnonUnreadable,
  mapRsshubError,
  parseCommentThreads,
  parseForumRss,
  parseRedditAtom,
  parseTiktokSearch,
  REDDIT_NAMESPACE,
  redditFeedUrl,
  threadVideoIds,
  TIKTOK_NAMESPACE,
  TIKTOK_NOT_CONFIGURED_MESSAGE,
  tiktokCodeOfStatus,
  tiktokReaderError,
  tiktokSearchUrl,
  videoTitles,
  withLimit,
  YOUTUBE_CHANNEL_ID,
  YOUTUBE_NAMESPACE,
  YOUTUBE_NOT_CONFIGURED_MESSAGE,
  youtubeApiUrl,
  youtubeErrorMessage,
  youtubeErrorReason,
  youtubeVideoOnly,
} from '../domain/rsshub-routes.ts';

/**
 * A failed read; `code` is what the run records. No parameter property: the worker's import graph
 * must stay erasable TypeScript, so it also runs from source under plain node.
 */
export class RsshubFetchError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'RsshubFetchError';
  }
}

/** What one route answered: its items and, when the route names it, the feed's title (a group's name). */
export interface RsshubFeed {
  title?: string;
  items: DataItem[];
}

/** Reads one RSSHub route; the hub's side of the worker (and of the fake used in tests). */
export interface RsshubFetcher {
  fetch(path: string, limit: number): Promise<RsshubFeed>;
  close(): Promise<void>;
}

export type RsshubResponse = { item?: DataItem[]; title?: string } | { error: { message?: string } };

/** The route shape `registerRoute` takes; only what the hub's routes set. */
export interface RsshubRoute {
  namespace: string;
  namespaceConfig: { name: string; url?: string };
  route: Record<string, unknown> & { path: string; handler: (ctx: RouteContext) => Promise<unknown> };
}

interface RouteContext {
  req: { param(name: string): string };
}

export type Ofetch = (url: string, options: { responseType: 'text'; headers: Record<string, string> }) => Promise<string>;

/** What the hub uses from the `rsshub` package; injectable so tests never load the real library. */
export interface RsshubLibrary {
  init(conf: Record<string, unknown>): Promise<void>;
  request(path: string): Promise<RsshubResponse>;
  registerRoute(namespace: string, route: RsshubRoute['route'], namespaceConfig?: RsshubRoute['namespaceConfig']): Promise<void>;
  ofetch: Ofetch;
}

const USER_AGENT = 'social-collector/0.1';

/** Reddit through its own Atom feeds, registered as RSSHub routes so it shares the fetch path. */
export function redditRoutes(ofetch: Ofetch): RsshubRoute[] {
  const feed = async (url: string, title: string) => ({
    title,
    link: url,
    item: parseRedditAtom(await ofetch(url, { responseType: 'text', headers: { 'user-agent': USER_AGENT } })),
  });
  const base = { maintainers: [], categories: ['social-media'], features: {} };
  const namespaceConfig = { name: 'Reddit (social-collector)', url: 'reddit.com' };
  return [
    {
      namespace: REDDIT_NAMESPACE,
      namespaceConfig,
      route: {
        ...base,
        path: '/sub/:sub',
        name: 'Subreddit new',
        example: `/${REDDIT_NAMESPACE}/sub/webdev`,
        handler: (ctx) => {
          const sub = ctx.req.param('sub');
          return feed(redditFeedUrl('sub', sub), `r/${sub}`);
        },
      },
    },
    {
      namespace: REDDIT_NAMESPACE,
      namespaceConfig,
      route: {
        ...base,
        path: '/search/:q',
        name: 'Search new',
        example: `/${REDDIT_NAMESPACE}/search/website`,
        handler: (ctx) => {
          const q = ctx.req.param('q');
          return feed(redditFeedUrl('search', q), `search ${q}`);
        },
      },
    },
  ];
}

/** A XenForo board through its own RSS, one item per thread; only the hosts in `FORUM_SITES`. */
export function forumRoutes(ofetch: Ofetch): RsshubRoute[] {
  return [
    {
      namespace: FORUM_NAMESPACE,
      namespaceConfig: { name: 'Forums (social-collector)' },
      route: {
        maintainers: [],
        categories: ['bbs'],
        features: {},
        path: '/:site/:board',
        name: 'Board threads',
        example: `/${FORUM_NAMESPACE}/otofun/374`,
        handler: async (ctx) => {
          const site = ctx.req.param('site');
          const board = ctx.req.param('board');
          const host = forumHost(site, board);
          if (!host) throw new Error(`No readable forum board ${site}/${board}`);
          const url = forumFeedUrl(host, board);
          const xml = await ofetch(url, { responseType: 'text', headers: { 'user-agent': USER_AGENT } });
          return { title: `${site} ${board}`, link: url, item: parseForumRss(xml, site) };
        },
      },
    },
  ];
}

/** What the YouTube routes need: the API key (from the worker's env) and a fetch, which tests replace. */
export interface YoutubeRouteOptions {
  key: string | undefined;
  fetch?: typeof fetch;
}

/** A search reads the videos of this many days back, newest first. */
export const YOUTUBE_SEARCH_DAYS = 7;
/** Videos one search reads the comments of. */
export const YOUTUBE_SEARCH_VIDEOS = 10;
/** Newest comments read per video: ten videos fill the 100 posts a search keeps (`YOUTUBE_SEARCH_MAX_ITEMS`). */
const YOUTUBE_SEARCH_COMMENTS_PER_VIDEO = 10;
const YOUTUBE_TIMEOUT_MS = 10_000;

/** A Data API answer that was not a success, with Google's reason (`commentsDisabled`, `quotaExceeded`). */
class YoutubeApiError extends Error {
  readonly reason: string | null;

  constructor(method: string, status: number, reason: string | null) {
    super(youtubeErrorMessage(method, status, reason));
    this.reason = reason;
    this.name = 'YoutubeApiError';
  }
}

/**
 * Comments of YouTube videos through the Data API: by channel (`commentThreads.list` over all its
 * videos, one call, then `videos.list` for the titles) and by keyword (`search.list` for the
 * newest Vietnamese videos, then the comments of each). The key travels only in the
 * `X-Goog-Api-Key` header; errors carry the method, status and Google's reason, never the key.
 */
export function youtubeRoutes(options: YoutubeRouteOptions): RsshubRoute[] {
  const doFetch = options.fetch ?? fetch;
  const call = async (method: 'commentThreads' | 'videos' | 'search', params: Record<string, string>): Promise<unknown> => {
    if (!options.key) throw new Error(`${YOUTUBE_NOT_CONFIGURED_MESSAGE}: no API key is set`);
    const res = await doFetch(youtubeApiUrl(method, params), {
      headers: { 'x-goog-api-key': options.key, accept: 'application/json', 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(YOUTUBE_TIMEOUT_MS),
    });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) throw new YoutubeApiError(method, res.status, youtubeErrorReason(body));
    return body;
  };
  const threads = (params: Record<string, string>) => call('commentThreads', { part: 'snippet', order: 'time', textFormat: 'plainText', ...params });
  const base = { maintainers: [], categories: ['social-media'], features: {} };
  const namespaceConfig = { name: 'YouTube (social-collector)', url: 'youtube.com' };
  return [
    {
      namespace: YOUTUBE_NAMESPACE,
      namespaceConfig,
      route: {
        ...base,
        path: '/channel/:id',
        name: 'Channel comments',
        example: `/${YOUTUBE_NAMESPACE}/channel/UCxxxxxxxxxxxxxxxxxxxxxx`,
        handler: async (ctx) => {
          const id = ctx.req.param('id');
          if (!YOUTUBE_CHANNEL_ID.test(id)) throw new Error(`No readable YouTube channel ${id}`);
          const body = await threads({ allThreadsRelatedToChannelId: id, maxResults: '100' });
          const ids = threadVideoIds(body).slice(0, 50);
          const titles = ids.length > 0 ? videoTitles(await call('videos', { part: 'snippet', id: ids.join(','), maxResults: '50' })) : new Map<string, string>();
          return { title: `YouTube ${id}`, link: `https://www.youtube.com/channel/${id}`, item: parseCommentThreads(body, titles) };
        },
      },
    },
    {
      namespace: YOUTUBE_NAMESPACE,
      namespaceConfig,
      route: {
        ...base,
        path: '/search/:q',
        name: 'Search comments',
        example: `/${YOUTUBE_NAMESPACE}/search/mua xe`,
        handler: async (ctx) => {
          const q = ctx.req.param('q');
          const found = await call('search', {
            part: 'snippet',
            q,
            type: 'video',
            order: 'date',
            regionCode: 'VN',
            relevanceLanguage: 'vi',
            publishedAfter: new Date(Date.now() - YOUTUBE_SEARCH_DAYS * 86_400_000).toISOString(),
            maxResults: String(YOUTUBE_SEARCH_VIDEOS),
          });
          const titles = videoTitles(found);
          const item = [];
          for (const video of titles.keys()) {
            try {
              item.push(...parseCommentThreads(await threads({ videoId: video, maxResults: String(YOUTUBE_SEARCH_COMMENTS_PER_VIDEO) }), titles));
            } catch (err) {
              // A video Google refuses on its own (comments off, gone since the search) is skipped; a key or quota error fails the read.
              if (err instanceof YoutubeApiError && youtubeVideoOnly(err.reason)) continue;
              throw err;
            }
          }
          // Newest first across videos, so a cut to the read's limit keeps the freshest comments.
          item.sort((a, b) => new Date(b.pubDate ?? 0).getTime() - new Date(a.pubDate ?? 0).getTime());
          return { title: `YouTube search ${q}`, link: `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`, item };
        },
      },
    },
  ];
}

/** What the TikTok route reads of an answer. */
export interface TiktokAnswer {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

/** The one call the TikTok route makes; tests replace it. */
export type TiktokFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<TiktokAnswer>;

/** What the TikTok route needs: the reader's address (from the worker's env) and a fetch, which tests replace. */
export interface TiktokRouteOptions {
  url: string | undefined;
  fetch?: TiktokFetch;
}

/**
 * Longest a TikTok read waits for the reader. The reader stops its own read at 90 s; the worker is
 * killed at 120 s, its start-up included, so the hub's answer always comes before that.
 */
export const TIKTOK_TIMEOUT_MS = 105_000;

/**
 * A connection straight to the reader. RSSHub may route the global fetch through the worker's
 * `PROXY_URI` (the exit node), which cannot resolve the reader's private name, so the call never
 * uses it. Made once per worker, on the first TikTok read.
 */
let directAgent: Agent | null = null;
const directFetch: TiktokFetch = (url, init) => {
  directAgent ??= new Agent();
  return undiciFetch(url, { ...init, dispatcher: directAgent });
};

/** Thrown with a fixed message (see `tiktokReaderError`), so nothing the reader said reaches the run. */
const tiktokFailure = (code: unknown): Error => new Error(tiktokReaderError(code));

/**
 * The comments TikTok shows under the videos a keyword finds, as the TikTok reader reads them.
 * Errors carry the reader's code and a fixed text, never the reader's address or its own words.
 */
export function tiktokRoutes(options: TiktokRouteOptions): RsshubRoute[] {
  const doFetch = options.fetch ?? directFetch;
  const search = async (q: string): Promise<DataItem[]> => {
    if (!options.url) throw new Error(`${TIKTOK_NOT_CONFIGURED_MESSAGE}: no reader address is set`);
    let res: TiktokAnswer;
    let body: unknown;
    try {
      res = await doFetch(tiktokSearchUrl(options.url, q), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIKTOK_TIMEOUT_MS) });
      body = await res.json().catch(() => null);
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw tiktokFailure(timedOut ? 'TIMEOUT' : 'UNREACHABLE');
    }
    if (!res.ok) {
      const code = typeof body === 'object' && body !== null && 'code' in body ? (body as { code: unknown }).code : undefined;
      throw tiktokFailure(typeof code === 'string' ? code : tiktokCodeOfStatus(res.status));
    }
    const items = parseTiktokSearch(body);
    if (items === null) throw tiktokFailure('MALFORMED');
    return items;
  };
  return [
    {
      namespace: TIKTOK_NAMESPACE,
      namespaceConfig: { name: 'TikTok (social-collector)', url: 'tiktok.com' },
      route: {
        maintainers: [],
        categories: ['social-media'],
        features: {},
        path: '/search/:q',
        name: 'Search comments',
        example: `/${TIKTOK_NAMESPACE}/search/mua xe`,
        handler: async (ctx) => {
          const q = ctx.req.param('q');
          // A search whose videos are all older than the reader's window answers no comments: an
          // empty read (it counts towards the empty streak), not the error RSSHub raises for an empty route.
          return { title: `TikTok search ${q}`, link: `https://www.tiktok.com/search?q=${encodeURIComponent(q)}`, item: await search(q), allowEmpty: true };
        },
      },
    },
  ];
}

/** Every route the hub registers on top of RSSHub's own. */
export const hubRoutes = (ofetch: Ofetch): RsshubRoute[] => [
  ...redditRoutes(ofetch),
  ...forumRoutes(ofetch),
  ...youtubeRoutes({ key: process.env.HUB_YOUTUBE_API_KEY }),
  ...tiktokRoutes({ url: process.env.HUB_TIKTOK_READER_URL }),
];

/**
 * Settings RSSHub reads from process.env at import time, so they are set before the import:
 * its logger is silenced (route errors come back as results), its file transport must not write
 * `./logs` relative to whatever the cwd is, and it must never use a Facebook session.
 */
export function prepareRsshubEnv(env: NodeJS.ProcessEnv = process.env): void {
  env.LOGGER_LEVEL = 'off';
  env.NO_LOGFILES = 'true';
  env.FACEBOOK_COOKIE = '';
}

async function loadRealLibrary(): Promise<RsshubLibrary> {
  prepareRsshubEnv();
  const name = 'rsshub';
  return (await import(name)) as RsshubLibrary;
}

export interface RsshubClientOptions {
  load?: () => Promise<RsshubLibrary>;
  routes?: (ofetch: Ofetch) => RsshubRoute[];
}

/** RSSHub as a library: set up on first use, then one `request` per read. */
export function createRsshubClient(options: RsshubClientOptions = {}): RsshubFetcher {
  const routes = options.routes ?? hubRoutes;
  let ready: Promise<RsshubLibrary> | null = null;

  const setup = async (): Promise<RsshubLibrary> => {
    const lib = await (options.load ?? loadRealLibrary)();
    // Empty FACEBOOK_COOKIE again in the config: RSSHub must read groups anonymously.
    await lib.init({ CACHE_TYPE: 'memory', FACEBOOK_COOKIE: '' });
    // Custom routes must be registered before the first request builds the route matcher.
    for (const r of routes(lib.ofetch)) await lib.registerRoute(r.namespace, r.route, r.namespaceConfig);
    return lib;
  };

  return {
    async fetch(path, limit) {
      ready ??= setup().catch((err: unknown) => {
        ready = null;
        throw err;
      });
      const lib = await ready;
      let data: RsshubResponse;
      try {
        data = await lib.request(withLimit(path, limit));
      } catch (err) {
        throw new RsshubFetchError('UPSTREAM_BROKEN', `The read threw: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (data && 'error' in data) {
        const message = String(data.error?.message || 'unknown read error (no such route?)');
        const hint = isAnonUnreadable(message) ? ' (the group is probably private: read it through an agent instead)' : '';
        throw new RsshubFetchError(mapRsshubError(message), `${message}${hint}`);
      }
      const title = typeof data?.title === 'string' && data.title.trim() ? data.title.trim() : undefined;
      return { ...(title ? { title } : {}), items: (data?.item ?? []).slice(0, limit) };
    },
    async close() {},
  };
}
