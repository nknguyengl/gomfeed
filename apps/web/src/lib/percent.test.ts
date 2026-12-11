import { describe, expect, it } from 'vitest';

import { percentText, scoreOfPercent } from './percent';

describe('percentText', () => {
  it('shows a 0–1 score as percent with one decimal at most', () => {
    expect(percentText(0.6)).toBe('60');
    expect(percentText(0.85)).toBe('85');
    expect(percentText(0.333)).toBe('33.3');
    expect(percentText(0.12345)).toBe('12.3');
    expect(percentText(0)).toBe('0');
    expect(percentText(1)).toBe('100');
  });
});

describe('scoreOfPercent', () => {
  it('reads a typed percent back as a 0–1 score', () => {
    expect(scoreOfPercent('60')).toBe(0.6);
    expect(scoreOfPercent(' 85 ')).toBe(0.85);
    expect(scoreOfPercent('60%')).toBe(0.6);
    expect(scoreOfPercent('33.3')).toBe(0.333);
    expect(scoreOfPercent('33,5')).toBe(0.335);
    expect(scoreOfPercent('0')).toBe(0);
    expect(scoreOfPercent('100')).toBe(1);
  });

  it('round-trips what it shows', () => {
    for (const score of [0, 0.05, 0.333, 0.6, 0.85, 1]) expect(scoreOfPercent(percentText(score))).toBe(score);
  });

  it('refuses anything that is not a number from 0 to 100', () => {
    for (const text of ['', ' ', '-1', '100.5', '101', 'abc', '0.6.1', '1e2', '60 %%']) expect(scoreOfPercent(text)).toBeNull();
  });
});
