import { loader } from 'fumadocs-core/source';
import { pageSchema } from 'fumadocs-core/source/schema';
import { defineDocs } from 'fumadocs-mdx/macro';
import { z } from 'zod';
import { defineDocsI18n } from '@gomfeed/web-kit/docs/i18n';

/** Vietnamese guides at `/docs/...`, the English ones at `/en/docs/...`, as the rest of the site. */
export const docsI18n = defineDocsI18n('default-locale');

/**
 * The web app's own guides: one text, served by every install and by gomfeed.com. A page may name
 * a `seoTitle` for search results when its sidebar title is shared with another page.
 */
const docs = defineDocs({
  dir: '../web/content/docs',
  docs: { schema: pageSchema.extend({ seoTitle: z.string().optional() }) },
});

export const docsSource = loader({ baseUrl: '/docs', source: docs.toFumadocsSource(), i18n: docsI18n });

/**
 * A guide's address without its language, ending in `/` as the exported folders are served
 * (`/docs/desktop/backups/`), as `localePath` takes it.
 */
export const guidePath = (slugs: readonly string[]) => ['/docs', ...slugs, ''].join('/');
