import { DEFAULT_DOWNLOAD_URL, isDownloadName, latestAssetUrl } from '@/features/agents/desktop-download';

/**
 * `/download/mac`, `/download/windows` and `/download/checksums` send the browser to that file of the
 * latest release. The host is GOMFEED_DOWNLOAD_URL when set (as for the install scripts), so staging
 * can point at its own releases.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ os: string }> }) {
  const { os } = await params;
  if (!isDownloadName(os)) return new Response('Not found', { status: 404 });
  const base = process.env.GOMFEED_DOWNLOAD_URL?.trim() || DEFAULT_DOWNLOAD_URL;
  return new Response(null, { status: 302, headers: { location: latestAssetUrl(os, base), 'cache-control': 'no-store' } });
}
