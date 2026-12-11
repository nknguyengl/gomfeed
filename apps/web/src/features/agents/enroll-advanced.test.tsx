import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE_ID } from '@/test/workspace';

import { EnrollAdvanced } from './enroll-advanced';

describe('EnrollAdvanced', () => {
  it('keeps the browserless enrolment folded until it is opened', async () => {
    const user = userEvent.setup();
    renderWithApp(<EnrollAdvanced ws={TEST_WORKSPACE_ID} />);
    const trigger = screen.getByRole('button', { name: 'Nâng cao: máy chủ không có màn hình (cho người rành kỹ thuật)' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('form', { name: 'Tạo mã đăng ký' })).toBeNull();

    await user.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(await screen.findByRole('form', { name: 'Tạo mã đăng ký' })).toBeTruthy();
  });
});
