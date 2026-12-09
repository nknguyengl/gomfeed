import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { ENROLLMENT } from '@/test/fixtures/agent-jobs';
import { TEAMMATE_USER } from '@/test/fixtures/workspace';
import { renderWithApp } from '@/test/render';
import { chooseOption } from '@/test/select';
import { TEST_WORKSPACE_ID } from '@/test/workspace';

import { EnrollPanel } from './enroll-panel';

const WS = TEST_WORKSPACE_ID;
const spied = () => vi.fn<HubFetcher>(createFakeFetcher());
const enrollBody = (fetcher: ReturnType<typeof spied>) => {
  const call = fetcher.mock.calls.find(([path, init]) => path.endsWith('/agents/enrollments') && init?.method === 'POST');
  return call && typeof call[1]?.body === 'string' ? (JSON.parse(call[1].body) as unknown) : undefined;
};

describe('EnrollPanel', () => {
  it('shows the token and command once, keeps them out of every cache, and forgets them on unmount', async () => {
    const user = userEvent.setup();
    const fetcher = spied();
    const view = renderWithApp(<EnrollPanel ws={WS} />, { fetcher });

    await user.click(await screen.findByRole('button', { name: 'Tạo token' }));
    expect((await screen.findByTestId('enrollment-command')).textContent).toBe(ENROLLMENT.command);
    expect(screen.getByTestId('enrollment-token').textContent).toBe(ENROLLMENT.token);
    expect(enrollBody(fetcher)).toEqual({});

    const qc = view.queryClient;
    await waitFor(() => expect(qc.getMutationCache().getAll().every((m) => m.state.data === undefined)).toBe(true));
    expect(JSON.stringify(qc.getQueryCache().getAll().map((q) => q.state.data))).not.toContain(ENROLLMENT.token);

    view.unmount();
    renderWithApp(<EnrollPanel ws={WS} />);
    expect(await screen.findByRole('button', { name: 'Tạo token' })).toBeTruthy();
    expect(screen.queryByTestId('enrollment')).toBeNull();
    expect(document.body.textContent).not.toContain(ENROLLMENT.token);
  });

  it('keeps the token up through Escape and hides it on Done', async () => {
    const user = userEvent.setup();
    renderWithApp(<EnrollPanel ws={WS} />);

    await user.click(await screen.findByRole('button', { name: 'Tạo token' }));
    await screen.findByTestId('enrollment');
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('enrollment')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Xong' }));
    await waitFor(() => expect(screen.queryByTestId('enrollment')).toBeNull());
    expect(document.body.textContent).not.toContain(ENROLLMENT.token);
  });

  it('sends the chosen owner', async () => {
    const user = userEvent.setup();
    const fetcher = spied();
    renderWithApp(<EnrollPanel ws={WS} />, { fetcher });

    await chooseOption(user, await screen.findByRole('combobox', { name: 'Chủ' }), /Lê Quốc Huy/);
    await user.click(screen.getByRole('button', { name: 'Tạo token' }));
    await screen.findByTestId('enrollment');
    expect(enrollBody(fetcher)).toEqual({ ownerUserId: TEAMMATE_USER });
  });
});
