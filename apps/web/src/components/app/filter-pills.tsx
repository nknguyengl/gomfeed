'use client';

import { useLayoutEffect, useRef, useState } from 'react';

import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

export interface FilterPillOption<T extends string> {
  value: T;
  label: string;
}

export interface FilterPillsProps<T extends string> {
  options: readonly FilterPillOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
  'aria-label': string;
}

interface Mark {
  left: number;
  width: number;
}

/**
 * A single-choice filter shown as pills. One pill is always pressed: pressing the pressed one
 * again keeps it. A raised mark slides under the pressed pill, as in the DS. A row too long for
 * the screen scrolls sideways instead of wrapping.
 */
export function FilterPills<T extends string>({ options, value, onValueChange, 'aria-label': label }: FilterPillsProps<T>) {
  const known = (next: string): next is T => options.some((option) => option.value === next);
  const rootRef = useRef<HTMLDivElement>(null);
  const [mark, setMark] = useState<Mark | null>(null);

  // Measured before paint, so the mark never shows under the old pill; the group's size changes
  // too when the labels change language or the font loads, so it is measured again then.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      const pressed = root.querySelector<HTMLElement>('[aria-pressed="true"]');
      setMark(pressed ? { left: pressed.offsetLeft, width: pressed.offsetWidth } : null);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    const group = root.firstElementChild;
    if (group) observer.observe(group);
    return () => observer.disconnect();
  }, [value, options]);

  return (
    <div ref={rootRef} className="max-w-full overflow-x-auto [scrollbar-width:none]">
      <ToggleGroup
        aria-label={label}
        value={[value]}
        onValueChange={(next) => {
          const picked = next[0];
          if (picked !== undefined && known(picked)) onValueChange(picked);
        }}
        spacing={0.5}
        className="bg-surface-raised relative rounded-full border p-0.75"
      >
        {mark ? (
          <span
            aria-hidden
            data-pill-mark=""
            className="bg-card shadow-subtle pointer-events-none absolute inset-y-0.75 left-0 rounded-full transition-[transform,width] duration-250 ease-[cubic-bezier(0.16,1,0.3,1)]"
            style={{ width: mark.width, transform: `translateX(${mark.left}px)` }}
          />
        ) : null}
        {options.map((option) => (
          <ToggleGroupItem
            key={option.value}
            value={option.value}
            className="text-muted-foreground hover:text-foreground aria-pressed:text-foreground relative z-10 h-7 min-w-0 max-md:h-8 rounded-full px-3 text-sm hover:bg-transparent aria-pressed:bg-transparent"
          >
            {option.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}
