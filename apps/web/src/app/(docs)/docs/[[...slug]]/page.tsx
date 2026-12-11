import { createRelativeLink } from 'fumadocs-ui/mdx';
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from 'fumadocs-ui/layouts/docs/page';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getLocale } from 'next-intl/server';
import { getMDXComponents } from '@gomfeed/web-kit/docs/mdx-components';

import { docsSource } from '@/lib/docs-source';

type GuideProps = { params: Promise<{ slug?: string[] }> };

/** The page at a slug in the reader's language; a page not yet translated shows in Vietnamese. */
async function guideAt(params: GuideProps['params']) {
  const { slug } = await params;
  const page = docsSource.getPage(slug, await getLocale());
  if (!page) notFound();
  return page;
}

export default async function GuidePage({ params }: GuideProps) {
  const page = await guideAt(params);
  const MDX = page.data.body;
  return (
    <DocsPage toc={page.data.toc} full={page.data.full}>
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription>{page.data.description}</DocsDescription>
      <DocsBody>
        <MDX components={getMDXComponents({ a: createRelativeLink(docsSource, page) })} />
      </DocsBody>
    </DocsPage>
  );
}

export async function generateMetadata({ params }: GuideProps): Promise<Metadata> {
  const page = await guideAt(params);
  return {
    title: page.data.title,
    description: page.data.description,
    // One address serves both languages (the cookie picks one).
    alternates: { canonical: page.url },
    openGraph: { title: page.data.title, description: page.data.description, url: page.url, type: 'article' },
  };
}
