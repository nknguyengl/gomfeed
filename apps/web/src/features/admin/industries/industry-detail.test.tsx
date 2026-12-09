import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { SYSTEM_INDUSTRY_SOURCES, UNSAFE_SOURCE_URLS } from '@/test/fixtures/system';
import { INDUSTRY } from '@/test/fixtures/settings';
import { renderWithApp } from '@/test/render';

import { IndustryDetail } from './industry-detail';

describe('IndustryDetail', () => {
  it('opens a web link of a source in a new tab and shows any other scheme as text', async () => {
    renderWithApp(<IndustryDetail id={INDUSTRY.id} />);
    const table = await screen.findByRole('table', { name: 'Nguồn của ngành' });
    await waitFor(() => expect(within(table).getAllByRole('row').slice(1)).toHaveLength(SYSTEM_INDUSTRY_SOURCES.length));
    const safe = within(table).getByRole('link', { name: 'https://www.facebook.com/groups/thuedev.demo' });
    expect(safe.getAttribute('target')).toBe('_blank');
    expect(safe.getAttribute('rel')).toContain('noopener');
    for (const url of UNSAFE_SOURCE_URLS) {
      expect(within(table).getByText(url, { exact: false }).closest('a')).toBeNull();
    }
    expect(within(table).getAllByRole('link')).toHaveLength(1);
  });

  it("shows the industry's lead definition", async () => {
    renderWithApp(<IndustryDetail id={INDUSTRY.id} />);
    expect(await screen.findByText(INDUSTRY.leadDefinition)).toBeTruthy();
  });
});
