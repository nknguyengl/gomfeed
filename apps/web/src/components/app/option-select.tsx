'use client';

import type { ReactNode } from 'react';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  /** A mark drawn before the label, in the list and in the closed select. */
  icon?: ReactNode;
}

export interface OptionSelectProps<T extends string> {
  options: readonly SelectOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
  /** The accessible name, when no visible label points at `id`. */
  'aria-label'?: string;
  id?: string;
  'aria-describedby'?: string;
  disabled?: boolean;
  className?: string;
}

/** A select over a fixed list of labelled values; a value outside the list is ignored. */
export function OptionSelect<T extends string>({
  options,
  value,
  onValueChange,
  'aria-label': label,
  'aria-describedby': describedBy,
  id,
  disabled,
  className,
}: OptionSelectProps<T>) {
  const known = (next: unknown): next is T => options.some((option) => option.value === next);
  return (
    <Select
      items={options}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (known(next)) onValueChange(next);
      }}
    >
      <SelectTrigger id={id} aria-label={label} aria-describedby={describedBy} className={className}>
        <SelectValue className="items-center gap-1.5">
          {(current: unknown) => {
            const option = options.find((o) => o.value === current);
            return option ? (
              <>
                {option.icon}
                {option.label}
              </>
            ) : null;
          }}
        </SelectValue>
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        <SelectGroup>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.icon}
              {option.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
