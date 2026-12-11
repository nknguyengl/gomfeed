import { loader } from 'fumadocs-core/source';
import { defineDocs } from 'fumadocs-mdx/macro';
import { defineDocsI18n } from '@gomfeed/web-kit/docs/i18n';

/** Vietnamese guides at `/docs/...`, the English ones at `/en/docs/...`, as the rest of the site. */
export const docsI18n = defineDocsI18n('default-locale');

/** The web app's own guides: one text, served by every install and by gomfeed.com. */
const docs = defineDocs({ dir: '../web/content/docs' });

export const docsSource = loader({ baseUrl: '/docs', source: docs.toFumadocsSource(), i18n: docsI18n });
