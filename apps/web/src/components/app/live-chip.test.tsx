import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { renderWithApp } from '@/test/render';

import { StreamChip } from './live-chip';

describe('StreamChip', () => {
  it.each([
    ['live', 'Trực tiếp'],
    ['connecting', 'Đang kết nối'],
    ['reconnecting', 'Đang kết nối lại'],
  ] as const)('says %s in words, not only by colour', (status, text) => {
    renderWithApp(<StreamChip status={status} />);
    const chip = screen.getByRole('status');
    expect(chip.textContent).toBe(text);
    expect(chip.dataset.status).toBe(status);
    expect(chip.querySelector('[data-tone]')?.getAttribute('data-tone')).toBe({ live: 'ok', connecting: 'off', reconnecting: 'warn' }[status]);
    expect(chip.getAttribute('title')).toBe('Cập nhật thời gian thực');
  });
});
