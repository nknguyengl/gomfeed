import { ERROR_CODES } from '@gomfeed/contracts';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { renderWithApp } from '@/test/render';

import en from '../../messages/en.json';
import vi from '../../messages/vi.json';

import { useErrorText } from './error-text';

function AllCodes({ codes }: { codes: readonly (string | null)[] }) {
  const errorText = useErrorText();
  return (
    <ul>
      {codes.map((code) => {
        const { short, text } = errorText(code);
        return <li key={code ?? 'none'} data-code={code ?? ''}>{`${short}|${text}`}</li>;
      })}
    </ul>
  );
}

describe('useErrorText', () => {
  it.each([
    ['vi', vi],
    ['en', en],
  ] as const)('has a label and a sentence for every error code in %s', (locale, messages) => {
    expect(Object.keys(messages.errors.codes).sort()).toEqual([...ERROR_CODES].sort());
    renderWithApp(<AllCodes codes={ERROR_CODES} />, { locale });
    for (const item of screen.getAllByRole('listitem')) {
      const code = item.dataset.code ?? '';
      const [short = '', text = ''] = (item.textContent ?? '').split('|');
      expect(short.length, code).toBeGreaterThan(0);
      expect(text.length, code).toBeGreaterThan(short.length);
      expect(text, code).not.toContain(code);
    }
  });

  it('gives a generic sentence for a code this build does not know', () => {
    renderWithApp(<AllCodes codes={['SOMETHING_NEW', null]} />);
    const [unknown, none] = screen.getAllByRole('listitem');
    expect(unknown?.textContent).toBe('Có lỗi|Có lỗi xảy ra. Thử lại sau giây lát.');
    expect(none?.textContent).toBe(unknown?.textContent);
  });
});
