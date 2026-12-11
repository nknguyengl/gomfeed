import { cn } from '../cn.ts';

/**
 * The Gom Feed mark, drawn inline so it takes the theme: an ink tile with a paper mark in light,
 * a paper tile with an ink mark in dark. Same geometry as apps/web/public/brand/logo-mark-small.svg.
 * The span carries the size, and the svg fills it with `!` because containers such as
 * SidebarMenuButton shrink every svg inside them to size-4.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn('inline-flex shrink-0', className)}>
      <svg viewBox="0 0 1024 1024" className="size-full!">
        <path
          className="fill-primary"
          d="M280 0H744C954 0 1024 70 1024 280V744C1024 954 954 1024 744 1024H280C70 1024 0 954 0 744V280C0 70 70 0 280 0Z"
        />
        <path
          className="stroke-primary-foreground"
          d="M726 512A214 214 0 1 1 578.1 308.5"
          fill="none"
          strokeWidth={156}
          strokeLinecap="round"
        />
        <circle className="fill-primary-foreground" cx={512} cy={512} r={96} />
      </svg>
    </span>
  );
}
