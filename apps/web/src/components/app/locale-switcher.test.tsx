import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithApp } from '@/test/render';

const setLocale = vi.hoisted(() => vi.fn(async (_locale: string) => {}));
const refresh = vi.hoisted(() => vi.fn());

vi.mock('@/i18n/actions', () => ({ setLocale }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { LocaleSwitcher } from './locale-switcher';

describe('LocaleSwitcher', () => {
  beforeEach(() => {
    setLocale.mockClear();
    refresh.mockClear();
  });

  it('switches Vietnamese to English and reloads the route', async () => {
    renderWithApp(<LocaleSwitcher />);
    await userEvent.click(screen.getByRole('button', { name: 'Ngôn ngữ: Tiếng Việt' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(setLocale).toHaveBeenCalledWith('en');
  });

  it('switches English back to Vietnamese', async () => {
    renderWithApp(<LocaleSwitcher />, { locale: 'en' });
    await userEvent.click(screen.getByRole('button', { name: 'Language: English' }));
    await waitFor(() => expect(setLocale).toHaveBeenCalledWith('vi'));
  });
});
