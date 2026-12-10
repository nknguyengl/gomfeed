import { InfoIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { fill, useStrings } from '../lib/i18n';

/**
 * The bar at the foot of a tab with unsaved changes: how many, and that saving restarts the server when
 * it does, with the buttons to drop them or save. Hidden while nothing changed.
 */
export function Savebar(props: { count: number; restarts: boolean; busy: boolean; onDiscard: () => void; onSave: () => void }) {
  const s = useStrings().control.savebar;
  if (props.count === 0 && !props.busy) return null;
  return (
    <div role="region" aria-label={s.label} className="flex items-center gap-3 border-t border-border bg-card px-8 py-3">
      <InfoIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <p aria-live="polite" className="min-w-0 flex-1 text-sm">
        {fill(s.count, { count: props.count })}
        {props.restarts && ` ${s.restarts}`}
      </p>
      <Button variant="ghost" disabled={props.busy} onClick={props.onDiscard}>
        {s.discard}
      </Button>
      <Button disabled={props.busy || props.count === 0} onClick={props.onSave}>
        {props.busy && <Spinner aria-hidden />}
        {props.restarts ? s.saveRestart : s.save}
      </Button>
    </div>
  );
}
