'use client';

import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  description?: string;
}

export interface SegmentedProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
  'aria-label': string;
  name?: string;
}

/**
 * Pick one of a few options laid out as cards side by side; arrow keys move the choice. As in the
 * DS, the checked card has a brand border and tint, and the focus outline sits on the radio.
 */
export function Segmented<T extends string>({ options, value, onValueChange, 'aria-label': label, name }: SegmentedProps<T>) {
  const known = (next: unknown): next is T => options.some((option) => option.value === next);
  return (
    <RadioGroup
      aria-label={label}
      name={name}
      value={value}
      onValueChange={(next) => {
        if (known(next)) onValueChange(next);
      }}
      className="grid-cols-1 sm:grid-cols-2"
    >
      {options.map((option) => (
        <label
          key={option.value}
          className="not-has-data-checked:hover:border-border-hover has-data-checked:border-brand has-data-checked:bg-brand/7 flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-[border-color,background-color]"
        >
          <RadioGroupItem value={option.value} className="mt-0.5" />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-medium">{option.label}</span>
            {option.description ? <span className="text-muted-foreground text-xs">{option.description}</span> : null}
          </span>
        </label>
      ))}
    </RadioGroup>
  );
}
