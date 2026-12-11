import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { CLI_AUTHORIZATION } from '@/test/fixtures/agent-jobs';
import { renderWithApp } from '@/test/render';
import { TEST_ME, TEST_WORKSPACE_ID } from '@/test/workspace';

const hardNavigate = vi.hoisted(() => vi.fn());
vi.mock('@/lib/hard-navigate', async (importOriginal) => ({ ...(await importOriginal<object>()), hardNavigate }));

import { CliAuthorize } from './cli-authorize';
import { cliCallbackUrl, parseCliLoginRequest } from './cli-login-request';

const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const STATE = 's'.repeat(43);
const QUERY = { port: '53682', state: STATE, challenge: CHALLENGE, host: 'demo-mac', os: 'darwin' };
const REQUEST = parseCliLoginRequest(QUERY);

describe('parseCliLoginRequest', () => {
  it('reads what gomfeed login sends', () => {
    expect(REQUEST).toEqual({ port: 53682, state: STATE, challenge: CHALLENGE, host: 'demo-mac', os: 'darwin' });
  });

  it.each([
    ['a privileged port', { port: '80' }],
    ['a port past the range', { port: '70000' }],
    ['a port that is not a number', { port: '5368x' }],
    ['a short state', { state: 'abc' }],
    ['a state outside base64url', { state: `${'s'.repeat(40)}/+=` }],
    ['a challenge of the wrong length', { challenge: CHALLENGE.slice(1) }],
    ['an empty host', { host: '  ' }],
    ['a long host', { host: 'h'.repeat(101) }],
    ['linux', { os: 'linux' }],
    ['a repeated parameter', { port: ['53682', '53683'] }],
    ['a missing parameter', { os: undefined }],
  ])('refuses %s', (_, change) => {
    expect(parseCliLoginRequest({ ...QUERY, ...change })).toBeNull();
  });
});

describe('cliCallbackUrl', () => {
  it('always goes back to 127.0.0.1 on the given port', () => {
    expect(cliCallbackUrl(REQUEST!, { code: CLI_AUTHORIZATION.code })).toBe(
      `http://127.0.0.1:53682/callback?code=${CLI_AUTHORIZATION.code}&state=${STATE}`,
    );
    expect(cliCallbackUrl(REQUEST!, { error: 'denied' })).toBe(`http://127.0.0.1:53682/callback?error=denied&state=${STATE}`);
  });
});

describe('CliAuthorize', () => {
  it('approves the machine in a workspace the member manages agents in, then hands the code to the CLI', async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<CliAuthorize request={REQUEST} workspaces={TEST_ME.workspaces} email={TEST_ME.user.email} />, { fetcher });

    expect(screen.getByText('demo-mac')).toBeTruthy();
    expect(document.body.textContent).toContain('macOS');
    // The viewer workspace cannot be picked.
    expect(document.body.textContent).toContain('Nhà Đất Thủ Đức');
    expect(document.body.textContent).not.toContain('Studio Ảnh Sài Gòn');

    await user.click(screen.getByRole('button', { name: 'Cho phép' }));
    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith(cliCallbackUrl(REQUEST!, { code: CLI_AUTHORIZATION.code })));
    const call = fetcher.mock.calls.find(([path, init]) => path.endsWith('/agents/cli-authorizations') && init?.method === 'POST');
    expect(call?.[0]).toContain(`/w/${TEST_WORKSPACE_ID}/`);
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ challenge: CHALLENGE, hostname: 'demo-mac', os: 'darwin' });
    // The pressed answer keeps its spinner through the navigation; the other one waits disabled.
    const allow = screen.getByRole('button', { name: 'Cho phép' });
    expect(allow.getAttribute('aria-busy')).toBe('true');
    expect(allow.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('button', { name: 'Hủy' })).toHaveProperty('disabled', true);
  });

  it('tells the CLI the member said no', async () => {
    const user = userEvent.setup();
    hardNavigate.mockClear();
    renderWithApp(<CliAuthorize request={REQUEST} workspaces={TEST_ME.workspaces} email={TEST_ME.user.email} />);
    await user.click(screen.getByRole('button', { name: 'Hủy' }));
    expect(hardNavigate).toHaveBeenCalledWith(cliCallbackUrl(REQUEST!, { error: 'denied' }));
  });

  it('explains when the member manages agents nowhere, and offers only Cancel', () => {
    const viewerOnly = TEST_ME.workspaces.filter((w) => w.role === 'viewer');
    renderWithApp(<CliAuthorize request={REQUEST} workspaces={viewerOnly} email={TEST_ME.user.email} />);
    expect(screen.getByText(/chưa có quyền thêm máy/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cho phép' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Hủy' })).toBeTruthy();
  });

  it('shows an error and nothing to approve for a malformed link', () => {
    renderWithApp(<CliAuthorize request={null} workspaces={TEST_ME.workspaces} email={TEST_ME.user.email} />);
    expect(screen.getByText(/Liên kết này hỏng hoặc đã hết hạn/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
