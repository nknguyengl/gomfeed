import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HubError } from '@/data/hub/errors';
import { renderWithApp } from '@/test/render';

import { UserFacingError } from './user-facing-error';
import { useErrorToast } from './use-error-toast';

afterEach(() => vi.restoreAllMocks());

/** The hook as a screen gets it, inside the app's providers. */
function errorToast(): (error: unknown, text?: string) => void {
  let toastOf: ((error: unknown, text?: string) => void) | undefined;
  function Probe() {
    toastOf = useErrorToast();
    return null;
  }
  renderWithApp(<Probe />);
  if (!toastOf) throw new Error('the probe did not render');
  return toastOf;
}

const action = (call: unknown[] | undefined) => (call?.[1] as { action?: { label: string; onClick: () => void } } | undefined)?.action;

describe('useErrorToast', () => {
  it('says the plain sentence, never the code, and copies the details from its action', async () => {
    // user-event provides the clipboard jsdom lacks.
    userEvent.setup();
    const error = vi.spyOn(toast, 'error');
    const success = vi.spyOn(toast, 'success');
    errorToast()(new HubError(409, 'AGENT_OFFLINE', 'No agent is online'));
    const [sentence] = error.mock.calls[0] ?? [];
    expect(sentence).toBe('Không có agent nào đang kết nối để làm việc này. Mở ứng dụng Gomfeed trên máy tính rồi thử lại.');
    expect(action(error.mock.calls[0])?.label).toBe('Sao chép chi tiết');

    action(error.mock.calls[0])?.onClick();
    await vi.waitFor(() => expect(success).toHaveBeenCalledWith('Đã sao chép chi tiết'));
    expect(await navigator.clipboard.readText()).toMatch(/^Mã lỗi: AGENT_OFFLINE\nMã HTTP: 409\nNội dung gốc: No agent is online\n/);
  });

  it('offers no copy for an error written for the user, which has nothing more to tell', () => {
    const error = vi.spyOn(toast, 'error');
    errorToast()(new UserFacingError('Token không hợp lệ.'));
    expect(error).toHaveBeenCalledWith('Token không hợp lệ.', {});
  });
});
