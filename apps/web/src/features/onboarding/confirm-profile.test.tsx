import type { CompanyCard, IndustrySuggestion } from '@gomfeed/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { INDUSTRY } from '@/test/fixtures/settings';
import { renderWithApp } from '@/test/render';

import { ConfirmProfile } from './confirm-profile';

const COMPANY: CompanyCard = { name: 'Xưởng App Việt', summary: 'Làm app theo yêu cầu.', services: ['App di động'], area: 'TP.HCM', customers: ['Chủ cửa hàng', 'Startup'] };
const SUMMARY_VI = 'Chủ shop và startup cần làm app, hay hỏi giá và thời gian làm.';

function suggestionWith(extra: Partial<IndustrySuggestion> = {}): IndustrySuggestion {
  return {
    match: INDUSTRY,
    proposal: null,
    reason: 'Mô tả nói về làm phần mềm.',
    company: COMPANY,
    read: { kind: 'description', url: null, pages: 0, chars: 0, problem: null },
    sources: [],
    ...extra,
  } as IndustrySuggestion;
}

function renderProfile(suggestion: IndustrySuggestion, company: CompanyCard = COMPANY, locale: 'vi' | 'en' = 'vi') {
  const onEditingChange = vi.fn();
  renderWithApp(<ConfirmProfile suggestion={suggestion} company={company} onChange={vi.fn()} readProblem={null} onEditingChange={onEditingChange} />, { locale });
  return { onEditingChange };
}

describe('ConfirmProfile', () => {
  it('tells who the customers are in Vietnamese, the English definition folded away', () => {
    renderProfile(suggestionWith({ leadSummaryVi: SUMMARY_VI }));
    const customers = screen.getByRole('region', { name: 'Khách bạn cần tìm' });
    expect(within(customers).getByText(SUMMARY_VI)).toBeTruthy();
    const chips = within(customers).getByRole('list', { name: 'Khách bạn cần tìm' });
    expect(within(chips).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Chủ cửa hàng', 'Startup']);
    const definition = within(customers).getByText(INDUSTRY.leadDefinition);
    expect(definition.closest('details')).not.toBeNull();
    expect(within(customers).getByText('Cách AI nhận ra khách (tiếng Anh)').tagName).toBe('SUMMARY');
  });

  it('falls back to the customer list when the research gave no Vietnamese sentence', () => {
    renderProfile(suggestionWith());
    const customers = screen.getByRole('region', { name: 'Khách bạn cần tìm' });
    expect(within(customers).getByText('Chủ cửa hàng · Startup')).toBeTruthy();
    expect(within(customers).queryByRole('list')).toBeNull();
    expect(within(customers).getByText(INDUSTRY.leadDefinition).closest('details')).not.toBeNull();
  });

  it('keeps the English definition as the main text in English', () => {
    renderProfile(suggestionWith({ leadSummaryVi: SUMMARY_VI }), COMPANY, 'en');
    const customers = screen.getByRole('region', { name: 'Clients to find' });
    expect(within(customers).getByText(INDUSTRY.leadDefinition).closest('details')).toBeNull();
    expect(within(customers).queryByText(SUMMARY_VI)).toBeNull();
  });

  it('calls a business without a name yours, with a way to add the name', async () => {
    const user = userEvent.setup();
    const { onEditingChange } = renderProfile(suggestionWith(), { ...COMPANY, name: '' });
    const company = screen.getByRole('region', { name: 'Doanh nghiệp' });
    expect(within(company).getByText('Doanh nghiệp của bạn')).toBeTruthy();
    expect(screen.queryByText('Chưa rõ')).toBeNull();
    await user.click(within(company).getByRole('button', { name: 'Thêm tên' }));
    expect(onEditingChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole('textbox', { name: 'Tên' })).toBeTruthy();
  });
});
