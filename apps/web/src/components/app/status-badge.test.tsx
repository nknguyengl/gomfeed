import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { renderWithApp } from '@/test/render';

import { StatusBadge, type StatusTone, TONE_CLASS } from './status-badge';

describe('StatusBadge', () => {
  it('paints every tone with its own DS text and tint', () => {
    expect(TONE_CLASS).toEqual({
      ok: 'bg-ok-bg text-ok',
      warn: 'bg-warn-bg text-warn',
      err: 'bg-err-bg text-err',
      info: 'bg-tone-info-bg text-tone-info',
      off: 'bg-off-bg text-off',
    });
  });

  it.each(Object.keys(TONE_CLASS) as StatusTone[])('always shows the label for the %s tone', (tone) => {
    renderWithApp(<StatusBadge tone={tone}>Đang chạy</StatusBadge>);
    const badge = screen.getByText('Đang chạy');
    expect(badge.getAttribute('data-tone')).toBe(tone);
    // The dot is decoration; the text carries the state.
    expect(badge.querySelector('[aria-hidden]')).toBeTruthy();
  });
});
