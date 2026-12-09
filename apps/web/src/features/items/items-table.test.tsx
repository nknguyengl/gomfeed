import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ITEMS } from '@/test/fixtures/items';
import { FIXTURE_NOW } from '@/test/fixtures/workspace';
import { renderWithApp } from '@/test/render';

import { ItemsTable } from './items-table';

describe('ItemsTable', () => {
  it('links out only to http(s) posts', () => {
    const [web, other] = ITEMS;
    if (!web || !other) throw new Error('need two item fixtures');
    const unsafe = { ...other, url: 'data:text/html,<p>x</p>' };
    renderWithApp(<ItemsTable items={[web, unsafe]} total={2} perPage={50} now={FIXTURE_NOW} selectedId={null} onSelect={() => {}} empty={() => null} />);

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute('href')).toBe(web.url);
  });
});
