import { render } from '@testing-library/react';
import { CHANNELS } from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';

import { BrandLogo, type BrandName } from './brand-logo.tsx';

const ALL: BrandName[] = [...CHANNELS, 'telegram', 'discord'];

describe('BrandLogo', () => {
  it.each(ALL)('draws a hidden logo for %s', (name) => {
    const { container } = render(<BrandLogo name={name} />);
    const svg = container.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.getAttribute('data-brand')).toBe(name);
    expect(svg?.querySelector('path, circle')).not.toBeNull();
  });

  it('draws the black marks in the text colour so they show on a dark surface', () => {
    for (const name of ['x', 'threads'] as const) {
      const { container } = render(<BrandLogo name={name} />);
      expect(container.querySelector('path')?.getAttribute('fill')).toBe('currentColor');
    }
  });

  it('draws the forum icon in the text colour and YouTube in its red', () => {
    const forum = render(<BrandLogo name="forum" />).container;
    expect(forum.querySelector('g')?.getAttribute('stroke')).toBe('currentColor');
    const youtube = render(<BrandLogo name="youtube" />).container;
    expect(youtube.querySelector('path')?.getAttribute('fill')).toBe('#FF0000');
  });

  it('gives each gradient logo on a page its own gradient id', () => {
    const { container } = render(
      <>
        <BrandLogo name="instagram" />
        <BrandLogo name="instagram" />
      </>,
    );
    const ids = [...container.querySelectorAll('radialGradient')].map((g) => g.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it('takes its size from className', () => {
    const { container } = render(<BrandLogo name="facebook" className="size-5" />);
    expect(container.querySelector('svg')?.getAttribute('class')).toContain('size-5');
  });
});
