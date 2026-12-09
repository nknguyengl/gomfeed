import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { renderWithApp } from '@/test/render';

import { EmptyPreview, PreviewRow, PreviewText } from './empty-preview';

describe('EmptyPreview', () => {
  it('labels its rows as an example and keeps them out of the accessibility tree and the tab order', () => {
    renderWithApp(
      <EmptyPreview caption="Bài sẽ hiện thế này.">
        <PreviewRow>
          <PreviewText>Cần người làm website cho tiệm spa.</PreviewText>
        </PreviewRow>
      </EmptyPreview>,
    );
    const preview = screen.getByText('Ví dụ').closest('[data-slot="empty-preview"]');
    expect(preview?.getAttribute('aria-hidden')).toBe('true');
    expect(preview?.hasAttribute('inert')).toBe(true);
    expect(preview?.textContent).toContain('Bài sẽ hiện thế này.');
    expect(screen.queryByText('Cần người làm website cho tiệm spa.', { ignore: '[aria-hidden] *' })).toBeNull();
  });
});
