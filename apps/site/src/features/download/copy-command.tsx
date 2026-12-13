'use client';

import { useEffect, useRef, useState } from 'react';
import type { DesktopOs } from '@gomfeed/web-kit/desktop-download';

import { trackDownload } from '../stats/site-stats';

/**
 * A command to paste into a terminal, with a button that copies it. Where the browser refuses the
 * clipboard, the button selects the command instead, ready for the keyboard's copy. An agent install
 * command (`statsOs`) counts the copy as a download of the command line for that system.
 */
export function CopyCommand({
  label,
  command,
  copyLabel,
  copiedLabel,
  statsOs,
}: {
  label: string;
  command: string;
  copyLabel: string;
  copiedLabel: string;
  statsOs?: DesktopOs;
}) {
  const code = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(id);
  }, [copied]);

  const select = () => {
    if (code.current) window.getSelection()?.selectAllChildren(code.current);
  };
  // Outside a secure page, and in some in-app browsers, there is no clipboard object at all.
  const copy = () => {
    if (statsOs) trackDownload({ target: 'cli', os: statsOs, place: 'download' });
    try {
      navigator.clipboard.writeText(command).then(() => setCopied(true), select);
    } catch {
      select();
    }
  };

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
