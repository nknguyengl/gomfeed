import { describe, expect, it } from 'vitest';

import { cn } from './utils';

describe('cn', () => {
  it('treats the house text sizes as sizes, not colors', () => {
    expect(cn('bg-primary text-primary-foreground', 'h-10 text-body')).toBe('bg-primary text-primary-foreground h-10 text-body');
    expect(cn('text-h2 font-semibold text-foreground')).toBe('text-h2 font-semibold text-foreground');
  });

  it('still lets a later size win over an earlier one', () => {
    expect(cn('text-sm', 'text-body')).toBe('text-body');
    expect(cn('text-h1', 'text-display')).toBe('text-display');
  });
});
