import { SourceRun } from '@gomfeed/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { renderWithApp } from '@/test/render';

import { RunOutcome } from './source-runs';

const run = (warnings: SourceRun['warnings']): SourceRun =>
  SourceRun.parse({
    id: '00000000-0000-4000-8000-000000000001',
    startedAt: '2026-12-11T08:00:00.000Z',
    finishedAt: '2026-12-11T08:00:40.000Z',
    jobId: null,
    fetched: 0,
    new: 0,
    updated: 0,
    errorCode: null,
    errorMessage: null,
    warnings,
  });

describe('RunOutcome', () => {
  it('says the warnings a run left in words, by their code', async () => {
    renderWithApp(<RunOutcome run={run([{ code: 'EMPTY_STREAK', n: 4 }, { code: 'SKIPPED_ITEMS', n: 2 }, { code: 'EMPTY_STREAK' }])} />);
    expect(await screen.findByText(/^4 lượt chạy liền nhau không lấy được bài nào: /)).toBeTruthy();
    expect(screen.getByText('2 bài bị bỏ qua vì không có đường dẫn riêng.')).toBeTruthy();
    expect(screen.getByText(/^Nhiều lượt chạy liền nhau không lấy được bài nào: /)).toBeTruthy();
    expect(screen.queryByText(/EMPTY_STREAK|SKIPPED_ITEMS/)).toBeNull();
  });

  it('tells an account outside the group from a page that came back empty for no clear reason', async () => {
    renderWithApp(<RunOutcome run={run([{ code: 'NOT_MEMBER' }, { code: 'SUSPECT_EMPTY' }])} />);
    expect(await screen.findByText(/^Tài khoản này chưa vào nhóm\./)).toBeTruthy();
    expect(screen.getByText(/^Trang mở được nhưng không thấy bài nào\./)).toBeTruthy();
    expect(screen.queryByText(/NOT_MEMBER|SUSPECT_EMPTY/)).toBeNull();
  });

  it('keeps a warning stored as a sentence out of sight, behind Details', async () => {
    const user = userEvent.setup();
    const stored = 'EMPTY_STREAK: 3 empty runs in a row, the route or page layout may have changed';
    const { container } = renderWithApp(<RunOutcome run={run([stored])} />);
    expect(await screen.findByText('Lượt chạy này có một cảnh báo. Mở Chi tiết để xem.')).toBeTruthy();
    expect(container.textContent).not.toContain(stored);
    await user.click(screen.getByRole('button', { name: 'Chi tiết' }));
    expect(within(container).getByText(new RegExp(stored))).toBeTruthy();
  });
});
