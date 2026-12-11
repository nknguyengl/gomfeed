import { createRelativeLink } from 'fumadocs-ui/mdx';
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from 'fumadocs-ui/layouts/docs/page';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { setRequestLocale } from 'next-intl/server';
import type { ComponentProps } from 'react';
import { getMDXComponents } from '@gomfeed/web-kit/docs/mdx-components';

import { docsSource } from '../../lib/docs-source';
import { shareMetadata } from '../../page-metadata';
import { LOCALES, type SiteLocale } from '../../site-config';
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

export async function GuidePage({ locale, params }: { locale: SiteLocale; params: GuideParams }) {
  setRequestLocale(locale);
  const page = await guideAt(locale, params);
  const MDX = page.data.body;
  return (
    <DocsPage toc={page.data.toc} full={page.data.full}>
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription>{page.data.description}</DocsDescription>
      <DocsBody>
        <MDX components={getMDXComponents({ a: localizedGuideLink(locale, page) })} />
      </DocsBody>
    </DocsPage>
  );
}

/** The page's title and summary, and its address in each language for search engines. */
export async function guideMetadata(locale: SiteLocale, params: GuideParams): Promise<Metadata> {
  const page = await guideAt(locale, params);
  const languages = Object.fromEntries(
    LOCALES.flatMap((other) => {
      const translated = docsSource.getPage(page.slugs, other);
      return translated ? [[other, translated.url]] : [];
    }),
  );
  return {
    title: page.data.title,
    description: page.data.description,
    alternates: { canonical: page.url, languages },
    ...(await shareMetadata(locale, { title: page.data.title, description: page.data.description, url: page.url, type: 'article' })),
  };
}
