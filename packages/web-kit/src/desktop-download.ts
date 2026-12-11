/** The systems the Gomfeed app is built for. */
export const DESKTOP_OSES = ['mac', 'windows'] as const;
export type DesktopOs = (typeof DESKTOP_OSES)[number];

/**
 * The release files `/download/<name>` leads to. The app's names carry no version, so the release
 * host's "latest" link always finds them (the release workflow uploads both spellings).
 */
export const DOWNLOAD_ASSETS = {
  mac: 'Gomfeed-universal.dmg',
  windows: 'Gomfeed-Setup-x64.exe',
  checksums: 'SHA256SUMS.txt',
} as const;
export type DownloadName = keyof typeof DOWNLOAD_ASSETS;

/**
 * Where the releases are when GOMFEED_DOWNLOAD_URL is not set; the install scripts use the same default.
 * The host mirrors each published GitHub Release under the same paths.
 */
export const DEFAULT_DOWNLOAD_URL = 'https://releases.gomfeed.com';

export const isDownloadName = (value: string): value is DownloadName => Object.hasOwn(DOWNLOAD_ASSETS, value);

/** The latest release's copy of a file, on a host laid out as GitHub Releases (`<base>/latest/download/<file>`). */
export function latestAssetUrl(name: DownloadName, base: string = DEFAULT_DOWNLOAD_URL): string {
  return `${base.replace(/\/+$/, '')}/latest/download/${DOWNLOAD_ASSETS[name]}`;
}

/**
 * The desktop system a browser runs on, from the Sec-CH-UA-Platform hint when the browser sends one,
 * else its user agent. Phones and tablets get undefined: an iPad says "Mac OS X" too.
 */
export function detectDesktopOs(platformHint: string | null | undefined, userAgent: string | null | undefined): DesktopOs | undefined {
  const platform = platformHint?.replaceAll('"', '').trim().toLowerCase();
  if (platform === 'macos') return 'mac';
  if (platform === 'windows') return 'windows';
  if (platform) return undefined;
  const ua = userAgent ?? '';
  if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return undefined;
  if (/Windows NT/i.test(ua)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'mac';
  return undefined;
}

/**
 * The one-line install of the agent for a system. The scripts (packaging/install) are served by
 * `origin` at /install.sh and /install.ps1: a Gomfeed web app, or gomfeed.com.
 */
export function installCommand(os: DesktopOs, origin: string): string {
  const base = origin.replace(/\/+$/, '');
  return os === 'mac' ? `curl -fsSL ${base}/install.sh | sh` : `irm ${base}/install.ps1 | iex`;
}
