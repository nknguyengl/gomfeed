import type { Metadata } from 'next';
import { fontVariables } from '@gomfeed/web-kit/fonts';

import { NotFoundPage } from '../features/not-found/not-found-page';
import { SITE_METADATA } from '../site-root';

import '@gomfeed/web-kit/styles/theme.css';

export const metadata: Metadata = { ...SITE_METADATA, title: 'Không tìm thấy trang · Page not found' };

/**
 * The one 404 page of the static export, for every address the site does not have. The host
 * cannot tell the visitor's language, so it speaks both.
 */
export default function GlobalNotFound() {
  return (
    <html lang="vi" className={fontVariables}>
      <body>
        <NotFoundPage />
      </body>
    </html>
  );
}
