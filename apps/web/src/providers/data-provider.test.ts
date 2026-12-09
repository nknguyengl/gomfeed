import { afterEach, describe, expect, it, vi } from 'vitest';

import { HubError } from '@/data/hub/errors';

import { onHubError } from './data-provider';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const actions = () => ({ toLogin: vi.fn(), refreshMe: vi.fn() });

afterEach(() => window.history.replaceState(null, '', '/'));

describe('onHubError', () => {
  it('sends a reader whose session ended back to log in, then here', () => {
    window.history.replaceState(null, '', '/w/ws-1/leads?stage=pending');
    const a = actions();
    onHubError(new HubError(401, 'NEED_LOGIN', 'no session'), a);
    expect(a.toLogin).toHaveBeenCalledWith('/w/ws-1/leads?stage=pending');
    expect(a.refreshMe).not.toHaveBeenCalled();
  });

  it('reads me and the page again on FORBIDDEN, since the role may have changed', () => {
    const a = actions();
    onHubError(new HubError(403, 'FORBIDDEN', 'no'), a);
    expect(a.refreshMe).toHaveBeenCalledOnce();
    expect(a.toLogin).not.toHaveBeenCalled();
  });

  it('leaves every other failure to the screen', () => {
    const a = actions();
    onHubError(new HubError(503, 'BUSY', 'down'), a);
    onHubError(new TypeError('Failed to fetch'), a);
    expect(a.toLogin).not.toHaveBeenCalled();
    expect(a.refreshMe).not.toHaveBeenCalled();
  });
});
