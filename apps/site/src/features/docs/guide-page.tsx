import { createRelativeLink } from 'fumadocs-ui/mdx';
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from 'fumadocs-ui/layouts/docs/page';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { ComponentProps } from 'react';
import { getMDXComponents } from '@gomfeed/web-kit/docs/mdx-components';

import { docsSource, guidePath } from '../../lib/docs-source';
import { guideModified } from '../../lib/guide-dates';
import { languageAlternates, shareMetadata } from '../../page-metadata';
import { localePath, otherLocale, type SiteLocale } from '../../site-config';
import { guideGraph, JsonLd } from '../../structured-data';
import { localizeGuideHref } from './guide-href';

export type GuideParams = Promise<{ slug?: string[] }>;

/** Every guide in one language, exported as its own page; a slug outside this list is a 404. */
export const guideParams = (locale: SiteLocale) => docsSource.getPages(locale).map((page) => ({ slug: page.slugs }));

/** The guide's links, each in the page's language (see localizeGuideHref). */
function localizedGuideLink(locale: SiteLocale, page: Parameters<typeof createRelativeLink>[1]) {
  const RelativeLink = createRelativeLink(docsSource, page);
  return function GuideLink({ href, ...props }: ComponentProps<'a'>) {
    return <RelativeLink href={localizeGuideHref(locale, href)} {...props} />;
  };
}

async function guideAt(locale: SiteLocale, params: GuideParams) {
  const { slug } = await params;
  const page = docsSource.getPage(slug, locale);
  if (!page) notFound();
  return page;
}

type Guide = Awaited<ReturnType<typeof guideAt>>;

/** The title search results and shares show; see guideMetadata. */
const searchTitle = (page: Guide, rootTitle: string) =>
  page.slugs.length === 0 ? rootTitle : (page.data.seoTitle ?? page.data.title);

/** The guide as structured data: an article, under the guide's first page and its folder's page. */
function guideStructuredData(locale: SiteLocale, page: Guide, rootTitle: string) {
  const trail = page.slugs.flatMap((_, depth) => {
    const above = docsSource.getPage(page.slugs.slice(0, depth), locale);
    return above ? [{ name: depth === 0 ? rootTitle : above.data.title, url: above.url }] : [];
  });
  const { url, data } = page;
  const article = { url, title: searchTitle(page, rootTitle), description: data.description, modified: guideModified(page.path) };
  return guideGraph(locale, article, trail);
}

export async function GuidePage({ locale, params }: { locale: SiteLocale; params: GuideParams }) {
  setRequestLocale(locale);
  const page = await guideAt(locale, params);
  const t = await getTranslations({ locale, namespace: 'docs' });
  const other = otherLocale(locale);
  const MDX = page.data.body;
  return (
    <DocsPage toc={page.data.toc} full={page.data.full}>
      <JsonLd graph={guideStructuredData(locale, page, t('meta.rootTitle'))} />
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription className="mb-0">{page.data.description}</DocsDescription>
      {/* A plain link, so crawlers reach every guide in the other language too. */}
      <p className="text-sm text-fd-muted-foreground">
        <a
          className="underline underline-offset-4 transition-colors hover:text-fd-foreground"
          href={localePath(other, guidePath(page.slugs))}
          hrefLang={other}
          lang={other}
        >
          {t('otherLanguage')}
        </a>
      </p>
      <DocsBody>
        <MDX components={getMDXComponents({ a: localizedGuideLink(locale, page) })} />
      </DocsBody>
    </DocsPage>
  );
}

/**
 * The page's title and summary, and its address in each language for search engines. The title is
 * the frontmatter's `seoTitle` where two guides share a sidebar title (the desktop app's and the
 * server's backups); the guides' first page stands for the whole guide, so it takes the guide's name.
 */
export async function guideMetadata(locale: SiteLocale, params: GuideParams): Promise<Metadata> {
  const page = await guideAt(locale, params);
  const t = await getTranslations({ locale, namespace: 'docs.meta' });
  const title = searchTitle(page, t('rootTitle'));
  const { description } = page.data;
  return {
    title: page.slugs.length === 0 ? { absolute: title } : title,
    description,
    alternates: { canonical: page.url, languages: languageAlternates(guidePath(page.slugs)) },
    ...(await shareMetadata(locale, { title, description, url: page.url, type: 'article' })),
  };
}
