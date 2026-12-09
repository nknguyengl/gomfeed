import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { renderWithApp } from '@/test/render';

import { LeadContact } from './lead-contact';

describe('LeadContact', () => {
  it('offers Zalo and a call for the number left in the post', () => {
    renderWithApp(<LeadContact text="Cần làm website, gọi mình 0912.345.678 nhé" />);
    const zalo = screen.getByRole('link', { name: 'Nhắn Zalo cho 0912 345 678' });
    expect(zalo.getAttribute('href')).toBe('https://zalo.me/0912345678');
    expect(zalo.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getByRole('link', { name: 'Gọi 0912 345 678' }).getAttribute('href')).toBe('tel:0912345678');
  });

  it('says how to ask for a number when the post has none', () => {
    renderWithApp(<LeadContact text="Cần làm website bán hàng, ai nhận inbox" />);
    expect(screen.getByText('Khách chưa để lại số. Trả lời dưới bài để xin Zalo.')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
