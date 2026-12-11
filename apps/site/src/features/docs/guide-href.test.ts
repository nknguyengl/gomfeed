import { describe, expect, it } from 'vitest';

import { localizeGuideHref } from './guide-href';

describe('localizeGuideHref', () => {
  it('keeps the guides at their written path on a Vietnamese page', () => {
    expect(localizeGuideHref('vi', '/docs/leads')).toBe('/docs/leads');
    expect(localizeGuideHref('vi', '/docs')).toBe('/docs');
  });

  it('leads an English page to the English guides, anchors and all', () => {
    expect(localizeGuideHref('en', '/docs/leads')).toBe('/en/docs/leads');
    expect(localizeGuideHref('en', '/docs')).toBe('/en/docs');
    expect(localizeGuideHref('en', '/docs/sources-and-topics#tune-which-posts-count-as-leads')).toBe(
      '/en/docs/sources-and-topics#tune-which-posts-count-as-leads',
    );
  });

  it('leaves every other address alone', () => {
    for (const href of ['https://gomfeed.com/download', '#top', '/docsearch', undefined]) {
      expect(localizeGuideHref('en', href)).toBe(href);
    }
  });
});
