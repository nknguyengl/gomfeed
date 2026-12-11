import type { Viewport } from 'next';
import { setRequestLocale } from 'next-intl/server';

import { downloadMetadata } from '../../../../features/download/download-meta';
import { DownloadPage } from '../../../../features/download/download-page';
import { LANDING_VIEWPORT } from '../../../../features/landing/landing-meta';

export const generateMetadata = () => downloadMetadata('vi');
export const viewport: Viewport = LANDING_VIEWPORT;

export default function Page() {
  setRequestLocale('vi');
  return <DownloadPage />;
}
