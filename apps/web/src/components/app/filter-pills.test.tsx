import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderWithApp } from '@/test/render';

import { FilterPills } from './filter-pills';

const OPTIONS = [
  { value: '24h', label: '24 giờ' },
  { value: '7d', label: '7 ngày' },
  { value: 'all', label: 'Tất cả' },
] as const;

function renderPills(value: (typeof OPTIONS)[number]['value'] = '24h') {
  const onValueChange = vi.fn();
  const view = renderWithApp(<FilterPills aria-label="Khoảng thời gian" options={OPTIONS} value={value} onValueChange={onValueChange} />);
  return Object.assign(onValueChange, { view });
}

/** jsdom lays nothing out, so each pill gets a fixed slot: 80 wide, one after the other. */
function layOutPills() {
  const slot = (el: HTMLElement) => OPTIONS.findIndex((option) => option.label === el.textContent);
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
    return Math.max(slot(this), 0) * 80;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return slot(this) >= 0 ? 72 + slot(this) : 0;
  });
}

afterEach(() => vi.restoreAllMocks());

describe('FilterPills', () => {
  it('is a labelled group with exactly the current pill pressed', () => {
    renderPills('7d');
    expect(screen.getByRole('group', { name: 'Khoảng thời gian' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '7 ngày' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: '24 giờ' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('reports the pill pressed', async () => {
    const onValueChange = renderPills();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Tất cả' }));
    expect(onValueChange).toHaveBeenCalledWith('all');
  });

  it('keeps the current pill when it is pressed again', async () => {
    const onValueChange = renderPills('24h');
    await userEvent.setup().click(screen.getByRole('button', { name: '24 giờ' }));
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it('slides the mark under the pressed pill', () => {
    layOutPills();
    const { view } = renderPills('7d');
    const mark = view.container.querySelector<HTMLElement>('[data-pill-mark]');
    expect(mark?.getAttribute('aria-hidden')).toBe('true');
    expect(mark?.style.transform).toBe('translateX(80px)');
    expect(mark?.style.width).toBe('73px');

    view.rerender(<FilterPills aria-label="Khoảng thời gian" options={OPTIONS} value="all" onValueChange={() => {}} />);
    expect(mark?.style.transform).toBe('translateX(160px)');
    expect(mark?.style.width).toBe('74px');
  });
});
