'use client';

import { useEffect, useId, useRef, useState } from 'react';

/**
 * The menu button of the landing bar on narrow screens, with the sheet it opens. It marks the
 * whole bar open, so the bar's CSS can turn the icon into a cross; Escape, a link or a click
 * outside closes it.
 */
export function LandingNavToggle({
  label,
  navLabel,
  links,
}: {
  label: string;
  navLabel: string;
  links: { href: string; label: string }[];
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const sheetId = useId();

  useEffect(() => {
    const nav = button.current?.closest('.lp-nav');
    nav?.classList.toggle('is-open', open);
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    const onClick = (e: MouseEvent) => {
      if (nav && !nav.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('click', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('click', onClick);
    };
  }, [open]);

  return (
    <>
      <button
        ref={button}
        className="lp-nav__toggle"
        type="button"
        aria-expanded={open}
        aria-controls={sheetId}
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
      >
        <svg viewBox="0 0 18 18" aria-hidden="true">
          <path d="M2 5h14" />
          <path d="M2 13h14" />
        </svg>
      </button>
      <nav id={sheetId} className="lp-nav__sheet" aria-label={navLabel} hidden={!open}>
        {links.map((l) => (
          <a key={l.href} href={l.href} onClick={() => setOpen(false)}>
            {l.label}
          </a>
        ))}
      </nav>
    </>
  );
}
