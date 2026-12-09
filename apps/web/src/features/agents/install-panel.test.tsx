import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { renderWithApp } from '@/test/render';

import { InstallPanel } from './install-panel';

const ORIGIN = 'https://app.example.test';

describe('InstallPanel', () => {
  it("leads with the app for the member's system and how to open it the first time", () => {
    renderWithApp(<InstallPanel origin={ORIGIN} os="windows" />, { locale: 'en' });

    expect(screen.getByRole('tab', { name: 'Windows' }).getAttribute('aria-selected')).toBe('true');
    const download = screen.getByTestId('download-windows');
    expect(download.getAttribute('href')).toBe('/download/windows');
    expect(download.textContent).toContain('Download Gomfeed for Windows');
    expect(screen.getByRole('heading', { name: /Open the file, then click More info/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Click Run anyway/ })).toBeTruthy();
    expect(screen.getByRole('img', { name: /after More info, with the Run anyway button/ }).getAttribute('src')).toBe(
      '/agents/windows-run-anyway.png',
    );
    expect(screen.getByRole('button', { name: 'If Windows says Smart App Control blocked the app' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /checksums/ }).getAttribute('href')).toBe('/download/checksums');
    expect(screen.queryByText(/runs on macOS and Windows/)).toBeNull();
  });

  it('numbers a Mac through Open Anyway once, and lets the member switch system', async () => {
    const user = userEvent.setup();
    renderWithApp(<InstallPanel origin={ORIGIN} os="mac" />, { locale: 'en' });

    expect(screen.getByTestId('download-mac').getAttribute('href')).toBe('/download/mac');
    const steps = screen.getAllByRole('listitem');
    expect(steps.map((step) => step.querySelector('h3')?.textContent)).toEqual([
      '1. Download the app',
      '2. Drag Gomfeed to Applications',
      '3. Open Gomfeed, then click Done',
      '4. Click Open Anyway in System Settings',
      "5. Enter the Mac's password, then open Gomfeed again",
      '6. Follow the app',
    ]);
    expect(steps[3]?.textContent).toContain('Privacy & Security');
    expect(within(steps[3]!).getByRole('img').getAttribute('src')).toBe('/agents/mac-open-anyway.png');
    expect(screen.queryByRole('button', { name: /Smart App Control/ })).toBeNull();

    await user.click(screen.getByRole('tab', { name: 'Windows' }));
    expect((await screen.findByTestId('download-windows')).getAttribute('href')).toBe('/download/windows');
  });

  it('says where the app runs when the system is not one it is built for', () => {
    renderWithApp(<InstallPanel origin={ORIGIN} />);

    expect(screen.getByRole('note').textContent).toContain('Ứng dụng Gomfeed chạy trên macOS và Windows');
    expect(screen.getByTestId('download-mac').textContent).toContain('Tải ứng dụng Gomfeed cho macOS');
  });

  it('leads a blocked Windows install from Smart App Control to the command line', async () => {
    const user = userEvent.setup();
    renderWithApp(<InstallPanel origin={ORIGIN} os="windows" />, { locale: 'en' });

    expect(screen.queryByText(/Option 2: turn Smart App Control off/)).toBeNull();
    await user.click(screen.getByRole('link', { name: /Does Windows mention Smart App Control/ }));
    expect(await screen.findByText('Option 2: turn Smart App Control off')).toBeTruthy();
    expect(screen.getByText('Once off, it does not come back on its own')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Open Advanced' }));
    const methods = await screen.findByRole('tablist', { name: 'Install method' });
    expect(within(methods).getByRole('tab', { name: 'Windows' }).getAttribute('aria-selected')).toBe('true');
    expect((await screen.findByTestId('install-windows')).textContent).toBe(`irm ${ORIGIN}/install.ps1 | iex`);
  });

  it('keeps the one-line installs and the setup command under the advanced section', async () => {
    const user = userEvent.setup();
    renderWithApp(<InstallPanel origin={ORIGIN} os="mac" />);

    expect(screen.queryByTestId('install-macos')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Cách nâng cao (dòng lệnh)' }));

    expect((await screen.findByTestId('install-macos')).textContent).toBe(`curl -fsSL ${ORIGIN}/install.sh | sh`);
    expect(screen.getByTestId('install-setup').textContent).toBe(`gomfeed setup --url ${ORIGIN}`);
  });

  it('copies the command of the chosen install method', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    renderWithApp(<InstallPanel origin={ORIGIN} os="mac" />, { locale: 'en' });

    await user.click(screen.getByRole('button', { name: 'Advanced (command line)' }));
    const methods = await screen.findByRole('tablist', { name: 'Install method' });
    await user.click(within(methods).getByRole('tab', { name: 'Windows' }));
    await user.click(await screen.findByRole('button', { name: 'Copy install command' }));
    expect(writeText).toHaveBeenLastCalledWith(`irm ${ORIGIN}/install.ps1 | iex`);

    await user.click(screen.getByRole('button', { name: 'Copy setup command' }));
    expect(writeText).toHaveBeenLastCalledWith(`gomfeed setup --url ${ORIGIN}`);
  });
});
