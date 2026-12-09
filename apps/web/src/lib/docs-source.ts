import { loader } from 'fumadocs-core/source';
import { defineDocs } from 'fumadocs-mdx/macro';

import { docsI18n } from './docs-i18n';

/** The user guides in content/docs, served at /docs. */
const docs = defineDocs({ dir: 'content/docs' });

export const docsSource = loader({ baseUrl: '/docs', source: docs.toFumadocsSource(), i18n: docsI18n });
