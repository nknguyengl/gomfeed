import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { HubError } from '@/data/hub/errors';
import { renderWithApp } from '@/test/render';

import { useDescribeError } from './describe-error';

function Describe({ error }: { error: unknown }) {
  return <p>{useDescribeError()(error)}</p>;
}

describe('useDescribeError', () => {
  it('tells a hub refusal in the reader language with the code at the end', () => {
    renderWithApp(<Describe error={new HubError(403, 'FORBIDDEN', 'role viewer lacks lead:write')} />);
    expect(screen.getByText('Vai trò của bạn chưa được phép làm thao tác này. Nhờ chủ sở hữu không gian làm việc cấp quyền. (Mã: FORBIDDEN)')).toBeTruthy();
  });

  it('never shows the hub message', () => {
    renderWithApp(<Describe error={new HubError(400, 'BAD_INPUT', 'name is required')} />, { locale: 'en' });
    expect(screen.getByText('Some information is not valid. Check the fields you just filled in and try again. (Code: BAD_INPUT)')).toBeTruthy();
    expect(screen.queryByText(/name is required/)).toBeNull();
  });

  it('keeps the message of an error the web raised itself', () => {
    renderWithApp(<Describe error={new Error('Token không hợp lệ')} />);
    expect(screen.getByText('Token không hợp lệ')).toBeTruthy();
  });

  it('falls back to a generic text for an error without a message', () => {
    renderWithApp(<Describe error={null} />, { locale: 'en' });
    expect(screen.getByText('Request failed')).toBeTruthy();
  });
});
