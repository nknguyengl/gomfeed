'use client';

import { SearchIcon } from 'lucide-react';

import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';

export interface SearchInputProps {
  value: string;
  onValueChange: (value: string) => void;
  /** Read as the field's name and shown as its placeholder. */
  label: string;
  className?: string;
}

/** A search box with a magnifier, named by its placeholder text. */
export function SearchInput({ value, onValueChange, label, className }: SearchInputProps) {
  return (
    <InputGroup className={className}>
      <InputGroupAddon>
        <SearchIcon aria-hidden />
      </InputGroupAddon>
      <InputGroupInput type="search" aria-label={label} placeholder={label} value={value} onChange={(e) => onValueChange(e.target.value)} />
    </InputGroup>
  );
}
