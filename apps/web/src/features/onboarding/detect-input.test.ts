import { describe, expect, it } from 'vitest';

import { detectInput } from './detect-input';

describe('detectInput', () => {
  it.each([
    ['xuongapp.example.com', 'xuongapp.example.com'],
    ['https://www.xuongapp.example.com/gioi-thieu', 'xuongapp.example.com'],
    ['http://shop.example.com:8080/a?b=1', 'shop.example.com'],
    ['  tencongty.vn  ', 'tencongty.vn'],
  ])('reads %s as a website', (raw, host) => {
    expect(detectInput(raw)).toEqual({ kind: 'site', url: raw.trim(), host });
  });

  it.each([
    ['facebook.com/thiepcuoimau', 'facebook.com/thiepcuoimau'],
    ['https://www.facebook.com/thiepcuoimau/', 'facebook.com/thiepcuoimau'],
    ['m.facebook.com/tentrang?ref=x', 'm.facebook.com/tentrang'],
    ['fb.com/tentrang', 'fb.com/tentrang'],
  ])('reads %s as a fanpage', (raw, host) => {
    expect(detectInput(raw)).toEqual({ kind: 'fanpage', url: raw, host });
  });

  it.each(['', '   ', 'Xưởng in thiệp cưới ở Tân Bình', 'Xem trang tencongty.vn của chúng tôi', 'thiệp-cưới', 'localhost'])('reads %j as a description', (raw) => {
    expect(detectInput(raw)).toEqual({ kind: 'text' });
  });
});
