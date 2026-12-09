import { afterEach, describe, expect, it, vi } from 'vitest';

import { GET } from './route';

const get = (os: string) => GET(new Request(`http://localhost/download/${os}`), { params: Promise.resolve({ os }) });

describe('GET /download/[os]', () => {
  afterEach(() => vi.unstubAllEnvs());

  it("sends each system to the latest release's app, and the checksums to their list", async () => {
    vi.stubEnv('GOMFEED_DOWNLOAD_URL', '');
    const mac = await get('mac');
    expect(mac.status).toBe(302);
    expect(mac.headers.get('location')).toBe('https://github.com/nknguyengl/gomfeed/releases/latest/download/Gomfeed-universal.dmg');
    expect((await get('windows')).headers.get('location')).toBe(
      'https://github.com/nknguyengl/gomfeed/releases/latest/download/Gomfeed-Setup-x64.exe',
    );
    expect((await get('checksums')).headers.get('location')).toBe(
      'https://github.com/nknguyengl/gomfeed/releases/latest/download/SHA256SUMS.txt',
    );
  });

  it('takes the release host from GOMFEED_DOWNLOAD_URL, as the install scripts do', async () => {
    vi.stubEnv('GOMFEED_DOWNLOAD_URL', 'https://staging.example.test/releases/');
    expect((await get('mac')).headers.get('location')).toBe('https://staging.example.test/releases/latest/download/Gomfeed-universal.dmg');
  });

  it('answers 404 for anything else', async () => {
    for (const os of ['linux', 'toString', '__proto__', 'MAC']) expect((await get(os)).status).toBe(404);
  });
});
