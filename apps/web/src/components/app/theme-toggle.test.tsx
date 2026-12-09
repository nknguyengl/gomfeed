import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { THEME_STORAGE_KEY, ThemeProvider } from '@/providers/theme-provider';
import { renderWithApp } from '@/test/render';

import { ThemeToggle } from './theme-toggle';

function renderToggle() {
  return renderWithApp(
    <ThemeProvider>
      <ThemeToggle />
    </ThemeProvider>,
  );
}

describe('ThemeToggle', () => {
  afterEach(() => {
    localStorage.clear();
    document.documentElement.className = '';
  });

  it('starts on the system theme', () => {
    renderToggle();
    expect(screen.getByRole('button', { name: 'Giao diện: tự động' })).toBeTruthy();
  });

  it('cycles system → dark → light, puts the class on <html> and stores the choice', async () => {
    const user = userEvent.setup();
    renderToggle();

    await user.click(screen.getByRole('button', { name: 'Giao diện: tự động' }));
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    await user.click(screen.getByRole('button', { name: 'Giao diện: tối' }));
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.classList.contains('light')).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');

    expect(screen.getByRole('button', { name: 'Giao diện: sáng' })).toBeTruthy();
  });
});
