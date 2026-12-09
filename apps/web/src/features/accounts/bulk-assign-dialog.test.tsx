import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { ACCOUNT_LIST } from '@/test/fixtures/accounts';
import { AGENT_LIST } from '@/test/fixtures/agents';
import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE_ID } from '@/test/workspace';

import { BulkAssignDialog } from './bulk-assign-dialog';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const WS = TEST_WORKSPACE_ID;
const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

describe('BulkAssignDialog', () => {
  it('offers only active agents and says so when there is none', async () => {
    const base = createFakeFetcher();
    const onlyRevoked: HubFetcher = (path, init) =>
      path.endsWith('/agents') ? json(200, { ...AGENT_LIST, items: AGENT_LIST.items.filter((agent) => agent.status === 'revoked') }) : base(path, init);
    renderWithApp(<BulkAssignDialog ws={WS} accounts={ACCOUNT_LIST.items.slice(0, 1)} onClose={vi.fn()} onAssigned={vi.fn()} />, { fetcher: onlyRevoked });
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.textContent).toContain('Chưa có agent nào đang hoạt động để gán.'));
    expect(within(dialog).getByRole('button', { name: 'Gán' }).hasAttribute('disabled')).toBe(true);
  });

  it('keeps the selection and shows why when the hub refuses', async () => {
    const user = userEvent.setup();
    const base = createFakeFetcher();
    const refusing: HubFetcher = (path, init) =>
      path.endsWith('/accounts/assignments') ? json(400, { error: { code: 'BAD_INPUT', message: 'No active agent with that id in this workspace' } }) : base(path, init);
    const onAssigned = vi.fn();
    renderWithApp(<BulkAssignDialog ws={WS} accounts={ACCOUNT_LIST.items.slice(0, 2)} onClose={vi.fn()} onAssigned={onAssigned} />, { fetcher: refusing });
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Gán' });
    await waitFor(() => expect(confirm.hasAttribute('disabled')).toBe(false));
    await user.click(confirm);
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(onAssigned).not.toHaveBeenCalled();
  });

  it('lists why when no account was assigned, without a toast that counts none', async () => {
    const user = userEvent.setup();
    const base = createFakeFetcher();
    const accounts = ACCOUNT_LIST.items.slice(0, 2);
    const noneFree: HubFetcher = (path, init) =>
      path.endsWith('/accounts/assignments')
        ? json(200, { assigned: [], skipped: accounts.map((account) => ({ accountId: account.id, reason: 'no_free_profile' })) })
        : base(path, init);
    renderWithApp(<BulkAssignDialog ws={WS} accounts={accounts} onClose={vi.fn()} onAssigned={vi.fn()} />, { fetcher: noneFree });
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Gán' });
    await waitFor(() => expect(confirm.hasAttribute('disabled')).toBe(false));
    await user.click(confirm);

    expect(await within(dialog).findByRole('list', { name: '2 tài khoản chưa được gán' })).toBeTruthy();
    expect(toast).not.toHaveBeenCalled();
  });
});
