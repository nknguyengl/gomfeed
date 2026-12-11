'use client';

import type { Lead } from '@gomfeed/contracts';
import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';

import { ErrorDetailsToggle } from '@/components/app/error-details';
import { useErrorText } from '@/lib/error-text';
import { formatDateTime } from '@/lib/format';
import { isWebUrl } from '@/lib/web-url';

import { PostStateBadge } from './outreach-labels';

const LINK_CLASS = 'text-link text-xs underline-offset-2 hover:underline';

/** Where the lead's approved comment stands: its posting state, attempt, link or error, with the error's code folded under "Details". */
export function PostStatus({ ws, post }: { ws: string; post: NonNullable<Lead['post']> }) {
  const t = useTranslations('outreach.post');
  const errorText = useErrorText();
  const format = useFormatter();
  return (
    <div className="flex flex-col gap-2" data-testid="post-status">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <PostStateBadge state={post.state} />
        <span>{t('attempt', { attempt: post.attempt })}</span>
        {post.state === 'scheduled' ? (
          <span className="text-muted-foreground">{t('notBefore', { time: formatDateTime(format, post.notBefore) })}</span>
        ) : null}
        {post.commentUrl && isWebUrl(post.commentUrl) ? (
          <a href={post.commentUrl} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
            {t('openComment')}
          </a>
        ) : null}
      </div>
      {post.error ? (
        <div className="flex flex-col items-start gap-1">
          <p className="text-err text-xs">{errorText(post.error.code).text}</p>
          <ErrorDetailsToggle details={{ code: post.error.code }} />
        </div>
      ) : null}
      {post.state === 'unknown' ? (
        <p className="text-xs">
          {t('unknown')}{' '}
          <Link href={`/w/${ws}/outreach/unknown`} className={LINK_CLASS}>
            {t('resolve')}
          </Link>
        </p>
      ) : null}
    </div>
  );
}
