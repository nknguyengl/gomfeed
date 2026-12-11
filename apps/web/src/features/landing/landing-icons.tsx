import { BrandLogo, type BrandName } from '@gomfeed/web-kit/brand-logo';

/**
 * The small line icons the landing panels draw. They take `currentColor` and the size their
 * CSS class gives them, and say nothing to assistive technology: the text beside them does.
 */

const PATHS = {
  search: (
    <>
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.5 10.5 3 3" />
    </>
  ),
  inbox: (
    <>
      <path d="M2.5 9h3l1 1.5h3l1-1.5h3" />
      <path d="M2.5 9 4 3.5h8L13.5 9v3.5h-11z" />
    </>
  ),
  clock: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5v3l2 1.5" />
    </>
  ),
  tick: <path d="m3.5 8.4 2.8 2.8 6.2-6.4" />,
  circle: <circle cx="8" cy="8" r="5.5" />,
  chevron: <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />,
  shield: (
    <>
      <path d="M8 1.8 13 4v3.6c0 3-2.1 5.4-5 6.6-2.9-1.2-5-3.6-5-6.6V4z" />
      <path d="m5.8 8 1.6 1.6 3-3.2" />
    </>
  ),
} as const;

export type UiIconName = keyof typeof PATHS;

export function UiIcon({ name, className = 'ui-icon' }: { name: UiIconName; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}

/** The tick drawn inside a checklist box. */
export function CheckTick() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="m4.5 8.2 2.3 2.3 4.7-5" />
    </svg>
  );
}

/** The arrow in a call to action: its stem draws in on hover. */
export function ActionArrow() {
  return (
    <svg className="lp-arrow" viewBox="0 0 12 12" aria-hidden="true">
      <path className="lp-arrow__stem" d="M1 6h8" />
      <path className="lp-arrow__head" d="M4.5 2.5 8 6l-3.5 3.5" />
    </svg>
  );
}

/** A network's or chat app's logo, sized by the landing CSS around it. */
export function NetworkLogo({ name }: { name: BrandName }) {
  return <BrandLogo name={name} className="lp-logo" />;
}
