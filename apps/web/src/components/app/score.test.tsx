import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { renderWithApp } from '@/test/render';

import { HIGH_SCORE, Score } from './score';

function chip(text: string) {
  const digits = screen.getByText(text);
  return digits.parentElement as HTMLElement;
}

describe('Score', () => {
  it('shows the score out of 100 and names it for screen readers', () => {
    renderWithApp(<Score score={0.643} />);
    expect(screen.getByText('64')).toBeTruthy();
    expect(screen.getByText('Điểm 64%')).toBeTruthy();
    expect(chip('64').hasAttribute('data-high')).toBe(false);
  });

  it('stands out from the high-score threshold up', () => {
    renderWithApp(<Score score={HIGH_SCORE} />);
    expect(chip('75').hasAttribute('data-high')).toBe(true);
  });

  it('shows a dash for a lead not scored yet', () => {
    renderWithApp(<Score score={null} />);
    expect(screen.getByText('—')).toBeTruthy();
    expect(screen.getByText('Chưa có điểm')).toBeTruthy();
    expect(chip('—').hasAttribute('data-high')).toBe(false);
  });

  it('speaks English when the locale is English', () => {
    renderWithApp(<Score score={0.9} />, { locale: 'en' });
    expect(screen.getByText('Score 90%')).toBeTruthy();
  });

  describe('as a bar', () => {
    it('fills the track to the score and keeps the spoken label', () => {
      const { container } = renderWithApp(<Score score={0.42} variant="bar" />);
      const fill = container.querySelector('[data-slot=score-fill]') as HTMLElement;
      expect(fill.style.width).toBe('42%');
      expect(fill.className).toContain('bg-primary');
      expect(container.querySelector('[data-slot=score-track]')?.getAttribute('aria-hidden')).toBe('true');
      expect(screen.getByText('Điểm 42%')).toBeTruthy();
    });

    it('turns warm for a hot lead', () => {
      const { container } = renderWithApp(<Score score={HIGH_SCORE} variant="bar" />);
      expect(container.querySelector('[data-variant=bar]')?.hasAttribute('data-high')).toBe(true);
      expect(container.querySelector('[data-slot=score-fill]')?.className).toContain('bg-hot');
    });

    it('shows a dash and no track for a lead not scored yet', () => {
      const { container } = renderWithApp(<Score score={null} variant="bar" />);
      expect(container.querySelector('[data-slot=score-track]')).toBeNull();
      expect(screen.getByText('—')).toBeTruthy();
      expect(screen.getByText('Chưa có điểm')).toBeTruthy();
    });

    it('draws a wider track in the detail view', () => {
      const { container } = renderWithApp(<Score score={0.5} variant="bar" size="lg" />);
      expect(container.querySelector('[data-slot=score-track]')?.className).toContain('w-24');
    });
  });
});
