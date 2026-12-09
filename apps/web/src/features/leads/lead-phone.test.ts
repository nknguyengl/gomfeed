import { describe, expect, it } from 'vitest';
import { phoneOf } from './lead-phone';

describe('phoneOf', () => {
  it.each([
    ['Ai nhận thì gọi 0912345678 nhé', '0912345678'],
    ['SĐT: 0912 345 678', '0912345678'],
    ['zalo 0912.345.678', '0912345678'],
    ['liên hệ 0912-345-678.', '0912345678'],
    ['+84 912 345 678', '0912345678'],
    ['84912345678', '0912345678'],
    ['số mình 0387654321 hoặc 0912345678', '0387654321'],
  ])('finds the number in %j', (text, digits) => {
    expect(phoneOf(text)?.digits).toBe(digits);
  });

  it('groups the number for reading', () => {
    expect(phoneOf('0912345678')?.display).toBe('0912 345 678');
  });

  it.each([
    ['Gọi tổng đài 1900 1234'],
    ['mã đơn 09123456789'],
    ['ngân sách 80.000.000 đồng'],
    ['tài khoản 1230912345678'],
    ['số cố định 0241234567'],
    ['Cần làm app bán hàng, ai nhận inbox'],
  ])('finds nothing in %j', (text) => {
    expect(phoneOf(text)).toBeNull();
  });
});
