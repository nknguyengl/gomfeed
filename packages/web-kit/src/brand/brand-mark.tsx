import { cn } from '../cn.ts';

// The mark's geometry: a rounded tile, an open ring and a dot.
const TILE = 'M280 0H744C954 0 1024 70 1024 280V744C1024 954 954 1024 744 1024H280C70 1024 0 954 0 744V280C0 70 70 0 280 0Z';
const RING = 'M726 512A214 214 0 1 1 578.1 308.5';

/**
 * The Gomfeed mark, drawn inline so it takes the theme: an ink tile with a paper mark in light,
 * a paper tile with an ink mark in dark. Same geometry as apps/web/public/brand/logo-mark-small.svg.
 * The span carries the size, and the svg fills it with `!` because containers such as
 * SidebarMenuButton shrink every svg inside them to size-4.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn('inline-flex shrink-0', className)}>
      <svg viewBox="0 0 1024 1024" className="size-full!">
        <path className="fill-primary" d={TILE} />
        <path
          className="stroke-primary-foreground"
          d={RING}
          fill="none"
          strokeWidth={156}
          strokeLinecap="round"
        />
        <circle className="fill-primary-foreground" cx={512} cy={512} r={96} />
      </svg>
    </span>
  );
}

/**
 * The same mark in fixed colours and a fixed size, for renderers with no stylesheet such as the
 * share images next/og draws.
 */
export function BrandMarkSvg({ size, ink, paper }: { size: number; ink: string; paper: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 1024 1024">
      <path fill={ink} d={TILE} />
      <path stroke={paper} d={RING} fill="none" strokeWidth={156} strokeLinecap="round" />
      <circle fill={paper} cx={512} cy={512} r={96} />
    </svg>
  );
}
