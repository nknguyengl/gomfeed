import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-intl/server', () => ({
  getTranslations: vi.fn(async (namespace: string) => (key: string) => `${namespace}.${key}`),
}));
const getSupportUrl = vi.hoisted(() => vi.fn(async (): Promise<string | null> => null));
vi.mock('@/data/support', () => ({ getSupportUrl }));

import { docsLayoutOptions } from './layout-options';

const iconLinks = async () => ((await docsLayoutOptions()).links ?? []).filter((link) => 'type' in link && link.type === 'icon');

describe('docsLayoutOptions', () => {
  beforeEach(() => getSupportUrl.mockResolvedValue(null));

  it('puts the support channel beside the theme switch, opening in a new tab', async () => {
    getSupportUrl.mockResolvedValue('https://support.example.com/gomfeed');
    expect(await iconLinks()).toMatchObject([
      { type: 'icon', url: 'https://support.example.com/gomfeed', label: 'help.support', external: true },
    ]);
  });

  it('leaves the support channel out when none is set', async () => {
    expect(await iconLinks()).toEqual([]);
  });

  it('opens a mail support address in place', async () => {
    getSupportUrl.mockResolvedValue('mailto:help@example.com');
    expect(await iconLinks()).toMatchObject([{ url: 'mailto:help@example.com', external: false }]);
  });
});
