import { describe, expect, it } from 'vitest';

import { llmsText } from './llms-text';

describe('llms.txt', () => {
  it('writes the name as the heading, the summary as a quote and each section as a list of links', () => {
    const text = llmsText('Gomfeed', 'Finds buyers.', [
      { title: 'Product', links: [{ title: 'Home', url: 'https://gomfeed.com/en/', description: 'What it is' }] },
      { title: 'Guides', links: [{ title: 'FAQ', url: 'https://gomfeed.com/en/docs/faq' }] },
    ]);
    expect(text).toBe(
      [
        '# Gomfeed',
        '',
        '> Finds buyers.',
        '',
        '## Product',
        '',
        '- [Home](https://gomfeed.com/en/): What it is',
        '',
        '## Guides',
        '',
        '- [FAQ](https://gomfeed.com/en/docs/faq)',
        '',
      ].join('\n'),
    );
  });

  it('leaves out a section with no links', () => {
    expect(llmsText('Gomfeed', 'Finds buyers.', [{ title: 'Empty', links: [] }])).not.toContain('## Empty');
  });
});
