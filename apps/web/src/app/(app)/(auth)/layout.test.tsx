import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderWithApp } from '@/test/render';

vi.mock('next-intl/server', () => ({ getTranslations: vi.fn(async () => (key: string) => key) }));
const getSupportUrl = vi.hoisted(() => vi.fn(async (): Promise<string | null> => null));
vi.mock('@/data/support', () => ({ getSupportUrl }));

import AuthLayout from './layout';

afterEach(() => getSupportUrl.mockResolvedValue(null));

describe('the sign-in and sign-up frame', () => {
  it('links the guides below the card, and no legal page', async () => {
    renderWithApp(await AuthLayout({ children: <p>card</p> }));
    const nav = screen.getByRole('navigation', { name: 'Hướng dẫn và hỗ trợ' });
    expect(within(nav).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/docs']);
  });

  it('offers the support channel when the hub has one', async () => {
    getSupportUrl.mockResolvedValue('https://support.example.com/gomfeed');
    renderWithApp(await AuthLayout({ children: <p>card</p> }));
    const support = screen.getByRole('link', { name: 'Trợ giúp và góp ý' });
    expect(support.getAttribute('href')).toBe('https://support.example.com/gomfeed');
    expect(support.getAttribute('target')).toBe('_blank');
  });
});
