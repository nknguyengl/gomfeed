import { describe, expect, it } from 'vitest';

import { foldText, matchesText } from './text-match';

describe('foldText', () => {
  it('drops Vietnamese diacritics and case, đ included', () => {
    expect(foldText('Nhà Đất Thủ Đức')).toBe('nha dat thu duc');
    expect(foldText('Cần làm ỨNG DỤNG')).toBe('can lam ung dung');
  });
});

describe('matchesText', () => {
  const fields = ['Minh Trần', 'Cần làm website bán hàng có VNPay'];

  it('matches everything for an empty or blank query', () => {
    expect(matchesText(fields, '')).toBe(true);
    expect(matchesText(fields, '   ')).toBe(true);
  });

  it('finds words with or without accents, in any field and any order', () => {
    expect(matchesText(fields, 'ban hang')).toBe(true);
    expect(matchesText(fields, 'vnpay tran')).toBe(true);
    expect(matchesText(fields, 'WEBSITE')).toBe(true);
  });

  it('needs every word of the query', () => {
    expect(matchesText(fields, 'website flutter')).toBe(false);
  });

  it('skips missing fields', () => {
    expect(matchesText([null, undefined, 'Bài viết ẩn danh'], 'an danh')).toBe(true);
    expect(matchesText([null], 'bat ky')).toBe(false);
  });
});
