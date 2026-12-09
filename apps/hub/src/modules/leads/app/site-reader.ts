import type { SiteReadProblem } from '@gomfeed/contracts';
import type { SiteTarget } from '../domain/site-text.ts';

/** What reading a link gave: the page text for the model, or why there is none. */
export type SiteReadResult =
  | { ok: true; kind: SiteTarget['kind']; url: string; pages: number; chars: number; text: string }
  | { ok: false; kind: SiteTarget['kind']; url: string; problem: SiteReadProblem };

/** Reads a checked link: a website through the page reader service, a fanpage through its link preview. */
export interface SiteReader {
  read(target: SiteTarget): Promise<SiteReadResult>;
}

/** The hub's `SiteReader`, or null when none is configured (no `HUB_FIRECRAWL_API_KEY`): links are not read. */
export const SITE_READER = Symbol('SITE_READER');
