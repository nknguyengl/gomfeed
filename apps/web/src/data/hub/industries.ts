import { type IndustryProfile, type IndustrySuggestion, LeadSettings, SuggestEvent } from '@gomfeed/contracts';

import { HubError } from './errors';
import { readEventStream } from './event-stream';
import type { HubFetcher } from './fetcher';
import { errorOf, hub, NoContent, wsHub } from './request';

/** The steps a suggestion reports before its result (see `SuggestEvent`). */
export type SuggestStep = Exclude<SuggestEvent, { type: 'done' | 'error' }>;

const unreachable = () => new HubError(0, 'BUSY', 'The hub is unreachable');

/** Waits before each new try, in a row, to read a suggestion whose connection dropped. */
export const RESUME_DELAYS_MS = [0, 1_000, 2_000, 4_000, 8_000];

/** Reads of one suggestion at most: each that got events restarts the delays above. */
const MAX_READS = 20;

/** A stream silent this long is dead (the hub sends a keep-alive every 15 s). */
export const STREAM_IDLE_MS = 40_000;

type SuggestEnd = { suggestion: IndustrySuggestion } | { error: HubError };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const isZod = (error: unknown) => error instanceof Error && error.name === 'ZodError';

/** Reads one stream to its end event; `end` is null when the connection dropped before it. */
async function follow(res: Response, onStep: (step: SuggestStep) => void, signal: AbortSignal): Promise<{ end: SuggestEnd | null; events: number }> {
  let end: SuggestEnd | null = null;
  let events = 0;
  if (!res.body) return { end, events };
  try {
    await readEventStream(
      res.body,
      (data) => {
        // A mismatch is a contract bug between hub and web: fail loudly instead of rendering garbage.
        const event = SuggestEvent.parse(JSON.parse(data));
        events += 1;
        if (event.type === 'done') end = { suggestion: event.suggestion };
        else if (event.type === 'error') end = { error: new HubError(event.status, event.code, event.message) };
        else onStep(event);
        return end !== null;
      },
      { idleMs: STREAM_IDLE_MS, signal },
    );
  } catch (error) {
    // A contract bug between hub and web, told like any hub failure rather than as zod's issue list.
    if (isZod(error)) throw new HubError(res.status, 'INTERNAL', 'The suggestion stream does not match the contract', false, { cause: error });
    console.warn('The suggestion stream dropped', error);
  }
  return { end, events };
}

/**
 * `POST /api/w/:ws/industries/suggest/stream` (`lead:configure`, any plan): an industry of the
 * catalog, or a new profile, for the member's website or fanpage, what they describe and the posts
 * the workspace collected; with the business as read, what was read, and public sources to follow.
 * The research takes a minute or more on a slow model, so it is read as a stream: `onStep` hears
 * each step and the business card as the model writes it, and no proxy cuts a silent wait.
 *
 * The hub runs it to its end whatever happens to the connection, and `GET` reads it again from its
 * first step. That is how this reads on when the connection drops, goes silent, or the page comes
 * back from the background (a phone suspends a hidden page and its connections, often without an
 * error), and when this member's previous research is still going.
 */
export const suggestIndustry = (fetcher: HubFetcher, ws: string, request: SuggestRequestBody, onStep?: (step: SuggestStep) => void) =>
  suggestOn(fetcher, `/w/${encodeURIComponent(ws)}/industries/suggest/stream`, request, onStep);

/**
 * `POST /api/me/industries/suggest/stream` (signed in, no workspace yet): the same research for the
 * wizard that creates its workspace when it saves, read the same way. It reads no collected posts,
 * and the hub limits it per account and day.
 */
export const suggestIndustryForMe = (fetcher: HubFetcher, request: SuggestRequestBody, onStep?: (step: SuggestStep) => void) =>
  suggestOn(fetcher, '/me/industries/suggest/stream', request, onStep);

/** What a suggestion is asked with. */
export interface SuggestRequestBody {
  url?: string;
  description?: string;
  buyerWords?: string;
  notBuyers?: string;
}

async function suggestOn(fetcher: HubFetcher, path: string, request: SuggestRequestBody, onStep: (step: SuggestStep) => void = () => undefined): Promise<IndustrySuggestion> {
  let reading: AbortController | null = null;
  const onVisible = () => {
    if (document.visibilityState === 'visible') reading?.abort();
  };
  const read = async (res: Response) => {
    reading = new AbortController();
    try {
      return await follow(res, onStep, reading.signal);
    } finally {
      reading = null;
    }
  };
  document.addEventListener('visibilitychange', onVisible);
  try {
    let end: SuggestEnd | null = null;
    let refused: HubError | null = null;
    try {
      const res = await fetcher(path, {
        method: 'POST',
        // The hub's CSRF guard requires this content type on cookie-carrying writes with a body.
        headers: { accept: 'text/event-stream', 'content-type': 'application/json' },
        body: JSON.stringify(request),
      });
      if (res.ok) end = (await read(res)).end;
      else {
        refused = await errorOf(res);
        if (refused.code !== 'RATE_LIMITED') throw refused;
      }
    } catch (error) {
      if (error instanceof HubError) throw error;
      // The request may have reached the hub before the network failed: look for its run below.
    }
    for (let reads = 0, failures = 0; !end && reads < MAX_READS && failures < RESUME_DELAYS_MS.length; reads += 1) {
      await sleep(RESUME_DELAYS_MS[failures]!);
      let res: Response;
      try {
        res = await fetcher(path, { headers: { accept: 'text/event-stream' } });
      } catch {
        failures += 1;
        continue;
      }
      if (res.status === 404) break;
      if (!res.ok) throw await errorOf(res);
      const got = await read(res);
      end = got.end;
      failures = got.events > 0 ? 0 : failures + 1;
    }
    if (!end) throw refused ?? unreachable();
    if ('error' in end) throw end.error;
    return end.suggestion;
  } finally {
    document.removeEventListener('visibilitychange', onVisible);
  }
}

/** `POST /api/w/:ws/industries` (`lead:configure`, any plan): proposes the profile and makes it the workspace's industry. */
export const createIndustry = (fetcher: HubFetcher, ws: string, profile: IndustryProfile) =>
  wsHub(fetcher, ws).post('/industries', LeadSettings, { profile });

/**
 * Before a new workspace is created for it: throws (409) unless the hub still holds `profile` as
 * the user's drafted industry, so a stale draft fails before a workspace exists.
 */
export const checkDraftedIndustry = (fetcher: HubFetcher, profile: IndustryProfile) =>
  hub(fetcher).post('/me/industries/drafted', NoContent, { profile });
