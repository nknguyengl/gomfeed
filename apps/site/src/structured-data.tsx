import { LOCALES, pageUrl, shareImagePath, SITE_URL, type SiteLocale } from './site-config';
import { downloadHref, homeHref, LICENSE_URL, SOURCE_URL } from './site-links';

/** One schema.org node, as JSON-LD writes it. */
export type Thing = { '@type': string } & Record<string, unknown>;

const ORGANIZATION_ID = `${SITE_URL}/#organization`;
const WEBSITE_ID = `${SITE_URL}/#website`;
const publisher = { '@id': ORGANIZATION_ID };

/** Gomfeed as the maker of the app and the guides, and gomfeed.com as its site: on every page. */
export function siteGraph(): Thing[] {
  return [
    {
      '@type': 'Organization',
      '@id': ORGANIZATION_ID,
      name: 'Gomfeed',
      url: `${SITE_URL}/`,
      logo: `${SITE_URL}/icon.svg`,
      sameAs: [SOURCE_URL],
    },
    { '@type': 'WebSite', '@id': WEBSITE_ID, name: 'Gomfeed', url: `${SITE_URL}/`, inLanguage: [...LOCALES], publisher },
  ];
}

/**
 * The desktop app, on the front and download pages. No version (the download links always fetch
 * the latest release) and no rating: the site has no real figures for either.
 */
export function softwareApplication(locale: SiteLocale, description: string): Thing {
  return {
    '@type': 'SoftwareApplication',
    // One node per language: each names its own page, language and description.
    '@id': `${pageUrl(homeHref(locale))}#app`,
    name: 'Gomfeed',
    description,
    url: pageUrl(homeHref(locale)),
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'macOS, Windows',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    license: LICENSE_URL,
    downloadUrl: pageUrl(downloadHref(locale)),
    image: `${SITE_URL}${shareImagePath(locale)}`,
    inLanguage: locale,
    publisher,
  };
}

/** A page above a guide, as its breadcrumb names it; `url` is the page's path. */
export type Crumb = { name: string; url: string };

/**
 * A guide as an article, and the pages above it (`trail`: the guide's first page, then each
 * folder's own page) as breadcrumbs. `title` is the guide's search title; `modified` is left out
 * where git does not know it.
 */
export function guideGraph(
  locale: SiteLocale,
  page: { url: string; title: string; description?: string; modified?: string },
  trail: Crumb[],
): Thing[] {
  const url = pageUrl(page.url);
  const article: Thing = {
    '@type': 'TechArticle',
    headline: page.title,
    ...(page.description ? { description: page.description } : {}),
    url,
    mainEntityOfPage: url,
    inLanguage: locale,
    image: `${SITE_URL}${shareImagePath(locale)}`,
    ...(page.modified ? { dateModified: page.modified } : {}),
    author: publisher,
    publisher,
    isPartOf: { '@id': WEBSITE_ID },
  };
  if (trail.length === 0) return [article];
  const crumbs = [...trail, { name: page.title, url: page.url }];
  return [
    article,
    {
      '@type': 'BreadcrumbList',
      itemListElement: crumbs.map((crumb, i) => ({ '@type': 'ListItem', position: i + 1, name: crumb.name, item: pageUrl(crumb.url) })),
    },
  ];
}

/**
 * JSON-LD inside the exported HTML. `<` is escaped, so no text in the data (a title, a
 * description) can close the script element.
 */
export function JsonLd({ graph }: { graph: Thing[] }) {
  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replaceAll('<', '\\u003c');
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}
