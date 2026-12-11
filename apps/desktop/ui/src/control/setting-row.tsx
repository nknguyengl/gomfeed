import type { ReactNode } from 'react';

/** The id of a setting's help line, for its control's `aria-describedby`. */
export const helpId = (id: string) => `${id}-help`;

/**
 * One setting of a card: at the left its name and a line on what it does; at the right its control
 * (`id` is the control's, for the label), and under it what is wrong with it. The variable it sets
 * (`name`) is no word for the person: it stays out of the text, a hover hint for whoever set Gomfeed up.
 * On a narrow window the control goes under the name.
 */
export function SettingRow(props: { id: string; label: string; name: string; help?: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 items-center gap-x-6 gap-y-2 px-4 py-3.5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <div className="flex min-w-0 flex-col gap-0.5">
        <label htmlFor={props.id} title={props.name} className="text-sm font-medium">
          {props.label}
        </label>
        {props.help && (
          <p id={helpId(props.id)} className="mt-0.5 text-sm text-muted-foreground">
            {props.help}
          </p>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-1.5">{props.children}</div>
    </div>
  );
}
