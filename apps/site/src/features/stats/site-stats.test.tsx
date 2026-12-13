import { cleanup, render, waitFor } from '@testing-library/react';
import { latestAssetUrl } from '@gomfeed/web-kit/desktop-download';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const posthog = vi.hoisted(() => ({ init: vi.fn(), capture: vi.fn() }));
const loaded = vi.hoisted(() => ({ slim: vi.fn(), extensions: vi.fn() }));

vi.mock('posthog-js/dist/module.slim', () => {
  loaded.slim();
  return { default: posthog };
});
vi.mock('posthog-js/dist/extension-bundles', () => {
  loaded.extensions();
  return { AnalyticsExtensions: { historyAutocapture: class {} } };
});

const KEY = 'phc_TestKey_0123456789'; // gitleaks:allow

/** A fresh copy of the module, so its loaded state does not carry from one test to the next. */
async function freshStats() {
  vi.resetModules();
  return import('./site-stats');
}

function setDoNotTrack(value: string | null) {
  Object.defineProperty(navigator, 'doNotTrack', { value, configurable: true });
}

/** The page's idle moments, run when a test says so. */
let idle: (() => void)[] = [];

beforeEach(() => {
  idle = [];
  vi.stubGlobal('requestIdleCallback', (task: () => void) => idle.push(task));
  vi.stubGlobal('cancelIdleCallback', () => {});
  document.documentElement.lang = 'vi';
});

/** Lets the page go idle: the waiting tasks run. */
function goIdle() {
  for (const task of idle.splice(0)) task();
}

afterEach(() => {
  // Unmount first: the component removes its listener and cancels its idle task with the stubs.
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  setDoNotTrack(null);
  document.body.innerHTML = '';
});

describe('SiteStats', () => {
  it('loads nothing on a build without the key', async () => {
    vi.stubEnv('NEXT_PUBLIC_STATS_KEY', '');
    const { SiteStats } = await freshStats();
    render(<SiteStats />);
    goIdle();
    expect(loaded.slim).not.toHaveBeenCalled();
    expect(posthog.init).not.toHaveBeenCalled();
  });

  it('loads nothing in a browser that asks not to be tracked', async () => {
    vi.stubEnv('NEXT_PUBLIC_STATS_KEY', KEY);
    setDoNotTrack('1');
    const { SiteStats } = await freshStats();
    render(<SiteStats />);
    goIdle();
    expect(loaded.slim).not.toHaveBeenCalled();
  });

  it('starts PostHog cookieless through gomfeed.com/gx once the page is idle', async () => {
    vi.stubEnv('NEXT_PUBLIC_STATS_KEY', KEY);
    const { SiteStats } = await freshStats();
    render(<SiteStats />);
    expect(posthog.init).not.toHaveBeenCalled();
    goIdle();
    await waitFor(() => expect(posthog.init).toHaveBeenCalledOnce());
    const [key, options] = posthog.init.mock.calls[0]!;
    expect(key).toBe(KEY);
    expect(options).toMatchObject({
      api_host: '/gx',
      cookieless_mode: 'always',
      person_profiles: 'never',
      capture_pageview: 'history_change',
      autocapture: false,
      disable_session_recording: true,
      disable_compression: true,
      respect_dnt: true,
    });
    expect(options.__extensionClasses).toHaveProperty('historyAutocapture');
  });

  it('counts a click on an app download with its place, and not on the checksums', async () => {
    vi.stubEnv('NEXT_PUBLIC_STATS_KEY', KEY);
    const { SiteStats } = await freshStats();
    render(
      <div data-stats-place="hero">
        <a href={latestAssetUrl('windows')} onClick={(e) => e.preventDefault()}>
          <span id="label">Tải cho Windows</span>
        </a>
        <a id="sums" href={latestAssetUrl('checksums')} onClick={(e) => e.preventDefault()}>
          SHA256SUMS
        </a>
        <SiteStats />
      </div>,
    );
    goIdle();
    await waitFor(() => expect(posthog.init).toHaveBeenCalled());
    document.getElementById('label')!.click();
    document.getElementById('sums')!.click();
    expect(posthog.capture).toHaveBeenCalledOnce();
    expect(posthog.capture).toHaveBeenCalledWith(
      'download_clicked',
      { target: 'windows', place: 'hero', locale: 'vi' },
      { transport: 'sendBeacon' },
    );
  });

  it('loads PostHog at a click made before the page went idle, sends the click, and loads it only once', async () => {
    vi.stubEnv('NEXT_PUBLIC_STATS_KEY', KEY);
    const { SiteStats, trackDownload } = await freshStats();
    render(<SiteStats />);
    trackDownload({ target: 'cli', os: 'mac', place: 'download' });
    expect(posthog.capture).not.toHaveBeenCalled();
    await waitFor(() => expect(posthog.capture).toHaveBeenCalledOnce());
    expect(posthog.capture.mock.calls[0]![1]).toEqual({ target: 'cli', os: 'mac', place: 'download', locale: 'vi' });
    goIdle();
    await Promise.resolve();
    expect(posthog.init).toHaveBeenCalledOnce();
  });

  it('drops a click when counting is off', async () => {
    vi.stubEnv('NEXT_PUBLIC_STATS_KEY', '');
    const { SiteStats, trackDownload } = await freshStats();
    render(<SiteStats />);
    trackDownload({ target: 'cli', os: 'windows', place: 'download' });
    goIdle();
    expect(posthog.capture).not.toHaveBeenCalled();
  });
});

describe('countingAllowed', () => {
  it('honours Do Not Track and Global Privacy Control', async () => {
    const { countingAllowed } = await freshStats();
    expect(countingAllowed({}, {})).toBe(true);
    expect(countingAllowed({ doNotTrack: '0' }, {})).toBe(true);
    expect(countingAllowed({ doNotTrack: '1' }, {})).toBe(false);
    expect(countingAllowed({ doNotTrack: 'yes' }, {})).toBe(false);
    expect(countingAllowed({}, { doNotTrack: '1' })).toBe(false);
    expect(countingAllowed({ globalPrivacyControl: true }, {})).toBe(false);
  });
});
