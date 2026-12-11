import { createFromSource } from 'fumadocs-core/search/server';

import { docsSource } from '../../lib/docs-source';

/**
 * The guides' search index, exported once as a file the browser searches itself: both languages,
 * each in its own index. The default tokenizer splits on Unicode word boundaries, so Vietnamese with
 * or without its marks is found.
 */
export const dynamic = 'force-static';
export const { staticGET: GET } = createFromSource(docsSource);
