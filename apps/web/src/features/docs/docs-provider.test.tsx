import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const setLocale = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/i18n/actions', () => ({ setLocale }));
const rootProps = vi.hoisted(() => ({ current: undefined as undefined | Record<string, unknown> }));
vi.mock('fumadocs-ui/provider/next', () => ({
  RootProvider: (props: Record<string, unknown>) => {
    rootProps.current = props;
    return null;
  },
}));

import { DOCS_SEARCH_API, DocsProvider } from './docs-provider';

describe('DocsProvider', () => {
  beforeEach(() => vi.clearAllMocks());

  it('searches outside /api, which goes to the hub', () => {
    render(<DocsProvider i18n={{ locale: 'vi' }}>x</DocsProvider>);
    expect(DOCS_SEARCH_API).toBe('/docs-search');
    expect(rootProps.current?.search).toEqual({ options: { api: '/docs-search' } });
  });

  it('stores a chosen language in the web cookie and re-renders the same address', async () => {
    render(<DocsProvider i18n={{ locale: 'vi' }}>x</DocsProvider>);
    const i18n = rootProps.current?.i18n as { locale: string; onLocaleChange: (v: string) => Promise<void> };
    expect(i18n.locale).toBe('vi');
    await i18n.onLocaleChange('en');
    expect(setLocale).toHaveBeenCalledWith('en');
    expect(refresh).toHaveBeenCalled();
  });
});
