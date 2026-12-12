import type { Node } from 'fumadocs-core/page-tree';

import en from '../../../messages/en.json';
import { type LlmsSection, llmsText } from '../../features/llms/llms-text';
import { docsSource } from '../../lib/docs-source';
import { pageUrl } from '../../site-config';
import { downloadHref, homeHref } from '../../site-links';

/** Exported once at build as out/llms.txt; no server answers it. */
export const dynamic = 'force-static';

/** The English guides as the sidebar orders them: one section per separator and per folder. */
function guideSections(nodes: Node[], title: string): LlmsSection[] {
  let current: LlmsSection = { title, links: [] };
  const sections = [current];
  for (const node of nodes) {
    if (node.type === 'separator') sections.push((current = { title: String(node.name), links: [] }));
    else if (node.type === 'folder') {
      sections.push(...guideSections(node.index ? [node.index, ...node.children] : node.children, String(node.name)));
      sections.push((current = { title, links: [] }));
    } else {
      const page = docsSource.getPages('en').find((p) => p.url === node.url);
      current.links.push({ title: String(node.name), url: pageUrl(node.url), description: page?.data.description });
    }
  }
  return sections;
}

/**
 * gomfeed.com for language models, in English: what Gomfeed is, the front and download pages,
 * then every guide with its summary.
 */
export function GET() {
  const site: LlmsSection = {
    title: en.landing.nav.product,
    links: [
      { title: en.landing.meta.title, url: pageUrl(homeHref('en')), description: en.landing.hero.lead },
      { title: en.download.meta.title, url: pageUrl(downloadHref('en')), description: en.download.meta.description },
    ],
  };
  const tree = docsSource.getPageTree('en');
  const text = llmsText('Gomfeed', en.landing.meta.description, [site, ...guideSections(tree.children, en.landing.nav.docs)]);
  return new Response(text, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
