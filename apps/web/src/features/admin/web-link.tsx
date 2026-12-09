import { isWebUrl } from '@/lib/web-url';
import { cn } from '@/lib/utils';

/**
 * A URL from a customer or a third party: a link that opens in a new tab when it is http(s), and
 * plain text otherwise, so no other scheme ever becomes something to click.
 */
export function WebLink({ url, className }: { url: string; className?: string }) {
  if (!isWebUrl(url)) return <span className={cn('break-all', className)}>{url}</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className={cn('break-all underline-offset-4 hover:underline', className)}>
      {url}
    </a>
  );
}
