import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: 'gomfeed.test' }) }));
vi.mock('server-only', () => ({}));
const getSessionUserId = vi.hoisted(() => vi.fn());
vi.mock('@/data/session', () => ({ getSessionUserId }));
const getSupportUrl = vi.hoisted(() => vi.fn(async (): Promise<string | null> => null));
vi.mock('@/data/support', () => ({ getSupportUrl }));

import type { ReactElement } from 'react';

import HomePage, { generateMetadata } from './page';

const landingProps = async () => ((await HomePage()) as ReactElement).props;

describe('the front page', () => {
  it('shows a visitor without a session the way to sign up', async () => {
    getSessionUserId.mockResolvedValueOnce(null);
    expect(await landingProps()).toEqual({ access: 'visitor', supportUrl: null });
  });

  it('shows it to a signed-in user too, with the way into the app', async () => {
    getSessionUserId.mockResolvedValueOnce('c5000000-0000-4000-8000-0000000000aa');
    getSupportUrl.mockResolvedValueOnce('mailto:help@example.com');
    expect(await landingProps()).toEqual({ access: 'app', supportUrl: 'mailto:help@example.com' });
  });

  it('titles itself without the app suffix and shares a picture from its own address', async () => {
    const meta = await generateMetadata();
    expect(meta.title).toEqual({ absolute: 'title' });
    expect(String(meta.metadataBase)).toBe('http://gomfeed.test/');
    expect(meta.alternates?.canonical).toBe('/');
    expect(meta.openGraph?.images).toEqual([{ url: '/landing/og.jpg', width: 1200, height: 630, alt: 'ogAlt' }]);
  });
});
