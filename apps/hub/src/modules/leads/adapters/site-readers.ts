import type { SiteReader, SiteReadResult } from '../app/site-reader.ts';
import type { SiteTarget } from '../domain/site-text.ts';

/** The hub's `SiteReader`: websites through Firecrawl, fanpages through their link preview. */
export function combineSiteReaders(readers: {
  website: (url: string) => Promise<SiteReadResult>;
  facebookPage: (url: string) => Promise<SiteReadResult>;
}): SiteReader {
  return {
    read: (target: SiteTarget) => (target.kind === 'website' ? readers.website(target.url) : readers.facebookPage(target.url)),
  };
}
