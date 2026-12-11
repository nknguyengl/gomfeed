import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ANDROID_CHROME, browseAs, MAC_SAFARI, WINDOWS_EDGE } from '../../test/browser';
import { DownloadButton, OtherSystemsLink } from './download-button';

const LABELS = { any: 'Tải ứng dụng', mac: 'Tải cho macOS', windows: 'Tải cho Windows' };

function renderButton() {
  render(
    <>
      <DownloadButton labels={LABELS} allHref="/download/" />
      <OtherSystemsLink label="Hệ khác / Xem tất cả" allHref="/download/" />
    </>,
  );
  const button = screen.getByRole('link', { name: /^Tải/ });
  const others = screen.getByRole('link', { name: 'Hệ khác / Xem tất cả', hidden: true });
  return { button, others };
}

describe('the download button', () => {
  it('downloads the Mac app on a Mac', () => {
    browseAs({ userAgent: MAC_SAFARI });
    const { button, others } = renderButton();
    expect(button.textContent).toBe('Tải cho macOS');
    expect(button.getAttribute('href')).toBe('https://releases.gomfeed.com/latest/download/Gomfeed-universal.dmg');
    expect(others.parentElement?.dataset.os).toBe('mac');
  });

  it('downloads the Windows installer on Windows', () => {
    browseAs({ userAgent: WINDOWS_EDGE });
    const { button } = renderButton();
    expect(button.textContent).toBe('Tải cho Windows');
    expect(button.getAttribute('href')).toBe('https://releases.gomfeed.com/latest/download/Gomfeed-Setup-x64.exe');
  });

  it('opens the download page anywhere else, with no second link beside it', () => {
    browseAs({ userAgent: ANDROID_CHROME, maxTouchPoints: 5 });
    const { button, others } = renderButton();
    expect(button.textContent).toBe('Tải ứng dụng');
    expect(button.getAttribute('href')).toBe('/download/');
    expect(others.parentElement?.dataset.os).toBe('any');
  });
});
