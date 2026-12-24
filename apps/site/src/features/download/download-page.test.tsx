import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { trackDownload } from '../stats/site-stats';
import { browseAs, WINDOWS_EDGE } from '../../test/browser';
import { renderWithSite } from '../../test/render';
import { DownloadPage, SETUP_COMMAND } from './download-page';

vi.mock('../stats/site-stats', () => ({ trackDownload: vi.fn() }));

const RELEASES = 'https://releases.gomfeed.com/latest/download';

describe('the download page', () => {
  it('offers the app for each system, its checksums and its release notes', () => {
    renderWithSite(<DownloadPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Tải Gomfeed' })).toBeTruthy();
    const mac = screen.getByRole('article', { name: 'macOS' });
    const windows = screen.getByRole('article', { name: 'Windows' });
    expect(within(mac).getByRole('link', { name: /Tải cho macOS/ }).getAttribute('href')).toBe(`${RELEASES}/Gomfeed-universal.dmg`);
    expect(within(windows).getByRole('link', { name: /Tải cho Windows/ }).getAttribute('href')).toBe(`${RELEASES}/Gomfeed-Setup-x64.exe`);
    for (const card of [mac, windows]) {
      expect(within(card).getByRole('link', { name: /Mã kiểm tra/ }).getAttribute('href')).toBe(`${RELEASES}/SHA256SUMS.txt`);
      expect(within(card).getByRole('link', { name: 'Ghi chú phát hành' }).getAttribute('href')).toBe('https://github.com/nknguyengl/gomfeed/releases');
    }
    expect(windows.textContent).toContain('Vẫn chạy');
  });

  it('offers the demo to a visitor not ready to install', () => {
    const { unmount } = renderWithSite(<DownloadPage />);
    expect(screen.getByRole('link', { name: 'Xem thử' }).getAttribute('href')).toBe('/demo/');
    unmount();
    renderWithSite(<DownloadPage />, { locale: 'en' });
    expect(screen.getByRole('link', { name: 'Try the demo' }).getAttribute('href')).toBe('/demo/?lang=en');
  });

  it('marks the card of the visitor\'s system', () => {
    browseAs({ userAgent: WINDOWS_EDGE });
    renderWithSite(<DownloadPage />);
    expect(screen.getByRole('article', { name: 'Windows' }).hasAttribute('data-match')).toBe(true);
    expect(screen.getByRole('article', { name: 'macOS' }).hasAttribute('data-match')).toBe(false);
  });

  it('gives the agent\'s install commands from gomfeed.com, the setup command and the agent guide', () => {
    const { container } = renderWithSite(<DownloadPage />, { locale: 'en' });
    const commands = [...container.querySelectorAll('code')].map((c) => c.textContent);
    expect(commands).toEqual([
      'curl -fsSL https://gomfeed.com/install.sh | sh',
      'irm https://gomfeed.com/install.ps1 | iex',
      SETUP_COMMAND,
    ]);
    expect(screen.getByRole('link', { name: 'Agent install guide' }).getAttribute('href')).toBe('/en/docs/computer-agent/');
  });

  it('copies a command and says so', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderWithSite(<DownloadPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Sao chép lệnh: macOS, trong Terminal' }));
    expect(writeText).toHaveBeenCalledWith('curl -fsSL https://gomfeed.com/install.sh | sh');
    await waitFor(() => expect(screen.getByText('Đã chép')).toBeTruthy());
    delete (navigator as unknown as Record<string, unknown>).clipboard;
  });

  it('counts a copied install command as a command-line download, and not the setup command', () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    vi.mocked(trackDownload).mockClear();
    renderWithSite(<DownloadPage />, { locale: 'en' });
    const copies = screen.getAllByRole('button', { name: /^Copy command/ });
    for (const button of copies) fireEvent.click(button);
    expect(vi.mocked(trackDownload).mock.calls).toEqual([
      [{ target: 'cli', os: 'mac', place: 'download' }],
      [{ target: 'cli', os: 'windows', place: 'download' }],
    ]);
    delete (navigator as unknown as Record<string, unknown>).clipboard;
  });

  it('marks the app downloads as the download page\'s, for the counts', () => {
    renderWithSite(<DownloadPage />);
    const mac = screen.getByRole('link', { name: /Tải cho macOS/ });
    expect(mac.closest('[data-stats-place]')?.getAttribute('data-stats-place')).toBe('download');
  });

  it('leads to the self-hosted setup guide and back to the front page\'s sections', () => {
    const { container } = renderWithSite(<DownloadPage />);
    expect(screen.getByRole('link', { name: 'Chạy bằng Docker Compose' }).getAttribute('href')).toBe('/docs/self-host/quick-start/');
    expect(screen.getByRole('link', { name: 'Kho mã trên GitHub' }).getAttribute('href')).toBe('https://github.com/nknguyengl/gomfeed');
    const all = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href')!);
    expect(all.filter((href) => href.startsWith('#'))).toEqual(['#top']);
    expect(all).toContain('/#faq');
    for (const href of all) expect(href, href).not.toMatch(/^\/(app|api|login|sign-up)\b/);
  });
});
