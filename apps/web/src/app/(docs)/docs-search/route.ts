import { createFromSource } from 'fumadocs-core/search/server';

import { docsSource } from '@/lib/docs-source';

/**
 * Search over the guides, both languages in one index: the default multilingual tokenizer splits on
 * Unicode word boundaries, so Vietnamese with or without its marks is found.
 */
export const { GET } = createFromSource(docsSource);
