import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { guideGraph, JsonLd, siteGraph, softwareApplication } from './structured-data';

const parse = (container: HTMLElement) => JSON.parse(container.querySelector('script[type="application/ld+json"]')!.textContent ?? '');

describe('structured data', () => {
  it('names the organisation and the site once, both languages on the site', () => {
    const [org, site] = siteGraph();
    expect(org).toMatchObject({ '@type': 'Organization', url: 'https://gomfeed.com/' });
    expect(site).toMatchObject({ '@type': 'WebSite', inLanguage: ['vi', 'en'], publisher: { '@id': org!['@id'] } });
  });

  it('describes the app with its language, share image and download page, and no made-up rating or version', () => {
    const app = softwareApplication('en', 'Reads posts.');
    expect(app).toMatchObject({
      '@type': 'SoftwareApplication',
      description: 'Reads posts.',
      inLanguage: 'en',
      operatingSystem: 'macOS, Windows',
      image: 'https://gomfeed.com/og/en.png',
      downloadUrl: 'https://gomfeed.com/en/download/',
    });
    expect(app).not.toHaveProperty('aggregateRating');
    expect(app).not.toHaveProperty('softwareVersion');
  });

  it('gives a guide breadcrumbs from the trail down to itself, and its date only when known', () => {
    const [article, crumbs] = guideGraph(
      'vi',
      { url: '/docs/desktop/backups', title: 'Sao lưu', modified: '2026-12-12T09:00:00+07:00' },
      [
        { name: 'Hướng dẫn', url: '/docs' },
        { name: 'Trên máy tính', url: '/docs/desktop' },
      ],
    );
    expect(article).toMatchObject({ '@type': 'TechArticle', headline: 'Sao lưu', url: 'https://gomfeed.com/docs/desktop/backups/', dateModified: '2026-12-12T09:00:00+07:00' });
    expect(crumbs).toMatchObject({ '@type': 'BreadcrumbList' });
    expect((crumbs!.itemListElement as { position: number; item: string }[]).map((c) => [c.position, c.item])).toEqual([
      [1, 'https://gomfeed.com/docs/'],
      [2, 'https://gomfeed.com/docs/desktop/'],
      [3, 'https://gomfeed.com/docs/desktop/backups/'],
    ]);
    expect(guideGraph('vi', { url: '/docs', title: 'Hướng dẫn' }, [])).toEqual([expect.not.objectContaining({ dateModified: expect.anything() })]);
  });

  it('writes the graph so no text in it can close the script element', () => {
    const { container } = render(<JsonLd graph={[{ '@type': 'Thing', name: '</script><b>x</b>' }]} />);
    expect(container.innerHTML).not.toContain('</script><b>');
    expect(parse(container)).toEqual({ '@context': 'https://schema.org', '@graph': [{ '@type': 'Thing', name: '</script><b>x</b>' }] });
  });
});
