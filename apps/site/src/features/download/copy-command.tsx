'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * A command to paste into a terminal, with a button that copies it. Where the browser refuses the
 * clipboard, the button selects the command instead, ready for the keyboard's copy.
 */
export function CopyCommand({ label, command, copyLabel, copiedLabel }: { label: string; command: string; copyLabel: string; copiedLabel: string }) {
  const code = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(id);
  }, [copied]);

  const copy = () =>
    navigator.clipboard.writeText(command).then(
      () => setCopied(true),
      () => {
        if (code.current) window.getSelection()?.selectAllChildren(code.current);
      },
    );

  return (
    <figure className="lp-dl-cmd">
      <figcaption>{label}</figcaption>
      <div className="lp-dl-cmd__row">
        <code ref={code}>{command}</code>
        <button type="button" className="lp-dl-cmd__copy" onClick={copy} aria-label={`${copyLabel}: ${label}`}>
          <span aria-live="polite">{copied ? copiedLabel : copyLabel}</span>
        </button>
      </div>
    </figure>
  );
}
