import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { renderWithApp } from '@/test/render';

import { SetupActions, SetupShell } from './setup-shell';
import { stepIndexOf } from './setup-steps';

describe('SetupShell', () => {
  it('marks the steps before the current one done and the current one active', () => {
    renderWithApp(
      <SetupShell title="Thiết lập · Xưởng" step={stepIndexOf('confirm')} heading="Hệ thống hiểu như vầy" exit={<button type="button">Làm sau</button>}>
        <p>nội dung</p>
      </SetupShell>,
    );
    const rail = screen.getByRole('list', { name: 'Các bước thiết lập' });
    const items = within(rail).getAllByRole('listitem');
    expect(items.map((li) => li.getAttribute('data-state'))).toEqual(['done', 'done', 'active', 'waiting', 'waiting']);
    expect(items[2]!.getAttribute('aria-current')).toBe('step');
    expect(items.filter((li) => li.hasAttribute('aria-current'))).toHaveLength(1);
    expect(screen.getByText('Bước 3/5')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Hệ thống hiểu như vầy' })).toBeTruthy();
    expect(screen.getByText('Thiết lập · Xưởng')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Làm sau' })).toBeTruthy();
  });

  it('names the current step beside the counter for the narrow layout, and moves the focus to a new heading', () => {
    const { rerender } = renderWithApp(
      <SetupShell title="t" step={0} heading="Tạo không gian làm việc">
        <p />
      </SetupShell>,
    );
    const counter = screen.getByText('Bước 1/5');
    expect(counter.textContent).toBe('Bước 1/5 · Không gian làm việc');
    expect(document.activeElement).not.toBe(screen.getByRole('heading', { level: 1 }));
    rerender(
      <SetupShell title="t" step={1} heading="Bạn bán gì?">
        <p />
      </SetupShell>,
    );
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Bạn bán gì?' }));
  });

  it('leaves the focus alone when only the heading text of the same view changes', () => {
    const { rerender } = renderWithApp(
      <SetupShell title="t" step={4} view="run" heading="Đã thấy 1 bài">
        <button type="button">Ở lại</button>
      </SetupShell>,
    );
    screen.getByRole('button', { name: 'Ở lại' }).focus();
    rerender(
      <SetupShell title="t" step={4} view="run" heading="Đã thấy 2 bài">
        <button type="button">Ở lại</button>
      </SetupShell>,
    );
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ở lại' }));
  });
});

describe('SetupActions', () => {
  it('shows back only when there is somewhere to go back to', async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();
    const { rerender } = renderWithApp(<SetupActions hint="Gợi ý">x</SetupActions>);
    expect(screen.queryByRole('button', { name: 'Quay lại' })).toBeNull();
    expect(screen.getByText('Gợi ý')).toBeTruthy();
    rerender(<SetupActions onBack={onBack}>x</SetupActions>);
    await user.click(screen.getByRole('button', { name: 'Quay lại' }));
    expect(onBack).toHaveBeenCalledOnce();
  });
});
