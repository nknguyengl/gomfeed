import { LinkButton } from '../../components/link-button';
import { BrandMark } from '@gomfeed/web-kit/brand-mark';
import { docsHref, downloadHref, homeHref } from '../../site-links';

import '../landing/landing.css';
import './not-found.css';

/** The 404 page in both languages, Vietnamese first, with the way back to each language's pages. */
export function NotFoundPage() {
  return (
    <div className="landing lp-nf">
      <main className="lp-wrap lp-nf__main">
        <a className="lp-logo" href={homeHref('vi')}>
          <BrandMark />
          Gom Feed
        </a>
        <section className="lp-nf__lang">
          <h1>Không tìm thấy trang này</h1>
          <p className="lp-muted">Địa chỉ có thể đã đổi, hoặc gõ chưa đúng.</p>
          <p className="lp-nf__links">
            <LinkButton href={homeHref('vi')}>Về trang chủ</LinkButton>
            <a className="lp-link" href={downloadHref('vi')}>Tải ứng dụng</a>
            <a className="lp-link" href={docsHref('vi')}>Hướng dẫn</a>
          </p>
        </section>
        <section className="lp-nf__lang" lang="en">
          <h2>This page could not be found</h2>
          <p className="lp-muted">The address may have changed, or it was mistyped.</p>
          <p className="lp-nf__links">
            <LinkButton href={homeHref('en')}>Go to the home page</LinkButton>
            <a className="lp-link" href={downloadHref('en')}>Download the app</a>
            <a className="lp-link" href={docsHref('en')}>Guides</a>
          </p>
        </section>
      </main>
    </div>
  );
}
