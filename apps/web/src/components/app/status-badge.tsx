import { Badge } from '@/components/reui/badge';

export type StatusTone = 'ok' | 'warn' | 'err' | 'info' | 'off';

/** The DS tone pairs: the tone's text on its own tint, the same in both themes through the tokens. */
export const TONE_CLASS = {
  ok: 'bg-ok-bg text-ok',
  warn: 'bg-warn-bg text-warn',
  err: 'bg-err-bg text-err',
  info: 'bg-tone-info-bg text-tone-info',
  off: 'bg-off-bg text-off',
} as const satisfies Record<StatusTone, string>;

/** A state shown as a tinted pill with a dot. The label is always there; color never carries meaning alone. */
export function StatusBadge({ tone, children }: { tone: StatusTone; children: string }) {
  return (
    <Badge variant="secondary" radius="full" data-tone={tone} className={`gap-1.25 px-2 ${TONE_CLASS[tone]}`}>
      <span aria-hidden className="size-1.25 rounded-full bg-current" />
      {children}
    </Badge>
  );
}
