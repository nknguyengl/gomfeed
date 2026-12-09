import { fireEvent, render, screen } from '@testing-library/react';
import { PlusIcon } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';

import { Button } from './button';

describe('Button', () => {
  it('renders as before when not loading', () => {
    const onClick = vi.fn();
    render(
      <Button onClick={onClick}>
        <PlusIcon data-icon="inline-start" />
        Lưu
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Lưu' });
    expect(button.getAttribute('aria-busy')).toBeNull();
    expect(button.hasAttribute('data-loading')).toBe(false);
    expect(button.querySelector('[data-slot="spinner"]')).toBeNull();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('shows one spinner in front while loading, busy, and takes no click', () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        <PlusIcon data-icon="inline-start" />
        Lưu
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Lưu' });
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.hasAttribute('data-loading')).toBe(true);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    const spinners = button.querySelectorAll('[data-slot="spinner"]');
    expect(spinners).toHaveLength(1);
    expect(button.firstElementChild).toBe(spinners[0]);
    expect(spinners[0]?.getAttribute('role')).toBeNull();
    // The leading icon gives way to the spinner, so there are never two in front.
    expect(button.className).toContain('data-loading:[&>[data-icon=inline-start]:not([data-slot=spinner])]:hidden');
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('keeps focus while loading', () => {
    const { rerender } = render(<Button>Lưu</Button>);
    const button = screen.getByRole('button', { name: 'Lưu' });
    button.focus();
    rerender(<Button loading>Lưu</Button>);
    expect(document.activeElement).toBe(button);
    expect(button.hasAttribute('disabled')).toBe(false);
  });

  it('does not submit its form while loading', () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <input aria-label="Tên" />
        <Button type="submit" loading>
          Lưu
        </Button>
      </form>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('swaps the icon of an icon button for the spinner', () => {
    render(
      <Button size="icon-sm" aria-label="Thêm" loading>
        <PlusIcon />
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Thêm' });
    expect(button.className).toContain('[&>svg:not([data-slot=spinner])]:hidden');
    expect(button.querySelectorAll('[data-slot="spinner"]')).toHaveLength(1);
  });

  it('stays blocked when loading ends but disabled is still set', () => {
    const onClick = vi.fn();
    render(
      <Button loading={false} disabled onClick={onClick}>
        Lưu
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Lưu' });
    expect(button.hasAttribute('disabled')).toBe(true);
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});
