import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HubError } from '@/data/hub/errors';
import { TEST_WORKSPACE_ID } from '@/test/workspace';

const { notFound, redirect } = vi.hoisted(() => ({
  // Both throw in Next, ending the render; the mocks do the same so nothing after them runs.
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
  redirect: vi.fn(() => {
    throw new Error('NEXT_REDIRECT');
  }),
}));
vi.mock('next/navigation', () => ({ notFound, redirect, unstable_rethrow: () => undefined }));
vi.mock('server-only', () => ({}));
const requirePermission = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@/data/session', () => ({ requirePermission }));
const getLead = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@/data/hub/leads', () => ({ getLead }));
vi.mock('@/data/hub/server-fetcher', () => ({ serverFetcher: vi.fn() }));

import LeadPage from './page';

const LEAD_ID = '1e000000-0000-4000-8000-000000000001';
const render = (leadId: string) => LeadPage({ params: Promise.resolve({ ws: TEST_WORKSPACE_ID, leadId }), searchParams: Promise.resolve({}) });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('the lead page', () => {
  it('opens the leads screen with the lead picked', async () => {
    await expect(render(LEAD_ID)).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledWith(`/w/${TEST_WORKSPACE_ID}/leads?lead=${LEAD_ID}`);
    expect(notFound).not.toHaveBeenCalled();
    // A client navigation skips the layout, so the page checks the role itself.
    expect(requirePermission).toHaveBeenCalledWith(TEST_WORKSPACE_ID, 'lead:read');
    expect(getLead).toHaveBeenCalledWith(expect.any(Function), TEST_WORKSPACE_ID, LEAD_ID);
  });

  it('lowercases an id written in capitals, as the hub writes ids', async () => {
    await expect(render(LEAD_ID.toUpperCase())).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenLastCalledWith(`/w/${TEST_WORKSPACE_ID}/leads?lead=${LEAD_ID}`);
  });

  it('is a 404 for an id that is not a lead id, without asking the hub', async () => {
    await expect(render('not-a-lead')).rejects.toThrow('NEXT_NOT_FOUND');
    expect(getLead).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it('is a 404 for a lead the hub does not have', async () => {
    getLead.mockRejectedValueOnce(new HubError(404, 'NOT_FOUND', 'No such lead.'));
    await expect(render(LEAD_ID)).rejects.toThrow('NEXT_NOT_FOUND');
    expect(redirect).not.toHaveBeenCalled();
  });

  it('still opens the screen when the hub could not be read', async () => {
    getLead.mockRejectedValueOnce(new HubError(503, 'BUSY', 'Try again.'));
    await expect(render(LEAD_ID)).rejects.toThrow('NEXT_REDIRECT');
    expect(notFound).not.toHaveBeenCalled();
  });
});
