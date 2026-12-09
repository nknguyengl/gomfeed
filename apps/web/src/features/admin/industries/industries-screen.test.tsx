import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { SYSTEM_INDUSTRIES } from '@/test/fixtures/system';
import { renderWithApp } from '@/test/render';

import { IndustriesScreen } from './industries-screen';

const APPROVED = SYSTEM_INDUSTRIES[0]!;
const PENDING = SYSTEM_INDUSTRIES[1]!;

const rowOf = async (name: string) => {
  const table = await screen.findByRole('table', { name: 'Ngành' });
  await waitFor(() => expect(within(table).getAllByRole('row').slice(1)).toHaveLength(SYSTEM_INDUSTRIES.length));
  return within(within(table).getAllByRole('row').find((row) => within(row).queryByText(name))!);
};

describe('IndustriesScreen', () => {
  it('shows the coverage of a priority industry and marks it thin', async () => {
    renderWithApp(<IndustriesScreen />);
    const row = await rowOf(APPROVED.nameVi);
    expect(row.getByText('Ưu tiên')).toBeTruthy();
    // Two kinds of source but one Facebook group.
    expect(row.getByText('Còn mỏng')).toBeTruthy();
    expect(row.getByText('2 loại')).toBeTruthy();
    expect(row.getByText('240')).toBeTruthy();
    expect(row.getByText('15%')).toBeTruthy();
    expect(row.getByText('30/200 bài')).toBeTruthy();
  });

  it('shows an industry nothing reads yet without a mark', async () => {
    renderWithApp(<IndustriesScreen />);
    const row = await rowOf(PENDING.nameVi);
    expect(row.queryByText('Ưu tiên')).toBeNull();
    expect(row.queryByText('Còn mỏng')).toBeNull();
    expect(row.getByText('0 loại')).toBeTruthy();
    expect(row.getAllByText('—').length).toBeGreaterThanOrEqual(2);
  });
});
