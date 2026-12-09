'use client';

import { XIcon } from 'lucide-react';
import { type ClipboardEvent, type KeyboardEvent, useState } from 'react';

import type { FieldControlProps } from '@/components/app/form-field';
import { Badge } from '@/components/reui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export interface TagInputLabels {
  /** Names the list of tags for screen readers. */
  list: string;
  /** Placeholder and name of the field a new tag is typed in. */
  add: string;
  addButton: string;
  remove: (value: string) => string;
  /** Shown when there is no tag. */
  none: string;
  /** Shown when an entry has fewer than `minWords` words; needed with `minWords`. */
  tooFewWords?: string;
}

export interface TagInputProps {
  values: readonly string[];
  onChange: (values: string[]) => void;
  labels: TagInputLabels;
  /** Most tags kept; further ones are dropped. */
  max: number;
  /** Longest tag; a longer entry is cut. */
  maxLength: number;
  /** Shortest tag; a shorter entry is ignored. */
  minLength?: number;
  /** Fewest words of a tag: a shorter entry stays in the field, with `labels.tooFewWords`. */
  minWords?: number;
  /** What splits a typed or pasted entry into several tags. */
  separators?: RegExp;
  /** Read only: tags without remove buttons, and no field. */
  disabled?: boolean;
  /** The label, hint and error of a surrounding `FormField`, tied to the field. */
  control?: FieldControlProps;
}

/**
 * Removable tags with a field that adds them, by Enter or the button. It is not a form of its own,
 * so it can sit in a form: Enter in the field adds the tag and never submits, and text left in the
 * field is added when it loses focus. A pasted text with separators becomes several tags. Repeats
 * are ignored, case aside.
 */
export function TagInput({ values, onChange, labels, max, maxLength, minLength = 1, minWords = 1, separators = /\n/, disabled = false, control }: TagInputProps) {
  const [next, setNext] = useState('');
  const [tooFew, setTooFew] = useState(false);

  const full = values.length >= max;

  const addAll = (text: string): void => {
    // Full: the typed text stays, so nothing is lost without a word; the disabled button says why.
    if (full) return;
    const known = new Set(values.map((value) => value.toLowerCase()));
    const added: string[] = [];
    const refused: string[] = [];
    for (const part of text.split(separators)) {
      const entry = part.trim().replace(/\s+/g, ' ').slice(0, maxLength);
      if (entry.length < minLength || known.has(entry.toLowerCase())) continue;
      if (entry.split(' ').length < minWords) {
        refused.push(entry);
        continue;
      }
      known.add(entry.toLowerCase());
      added.push(entry);
    }
    if (added.length > 0) onChange([...values, ...added].slice(0, max));
    // A refused entry is left to finish, never dropped without a word.
    setNext(refused.join(', '));
    setTooFew(refused.length > 0);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Enter that ends an IME composition (Vietnamese Telex, for one) only confirms the word; Safari
    // reports it as key code 229 once the composition has ended.
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    addAll(next);
  };

  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData('text');
    if (!separators.test(text)) return;
    event.preventDefault();
    const field = event.currentTarget;
    addAll(`${next.slice(0, field.selectionStart ?? next.length)}${text}${next.slice(field.selectionEnd ?? next.length)}`);
  };

  return (
    <div className="flex flex-col gap-3">
      {values.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label={labels.list}>
          {values.map((value) => (
            <li key={value}>
              <Badge variant="outline" className="gap-1">
                {value}
                {disabled ? null : (
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground transition-colors"
                    aria-label={labels.remove(value)}
                    onClick={() => onChange(values.filter((v) => v !== value))}
                  >
                    <XIcon aria-hidden className="size-3" />
                  </button>
                )}
              </Badge>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground text-sm">{labels.none}</p>
      )}
      {disabled ? null : (
        <div className="flex max-w-sm items-center gap-2">
          <Input
            {...control}
            aria-label={control ? undefined : labels.add}
            placeholder={labels.add}
            maxLength={maxLength}
            value={next}
            onChange={(e) => {
              setNext(e.target.value);
              setTooFew(false);
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            // Text typed but not added yet counts when the member moves on, to Save for one.
            onBlur={() => {
              if (next.trim() !== '') addAll(next);
            }}
          />
          <Button type="button" variant="outline" disabled={full} onClick={() => addAll(next)}>
            {labels.addButton}
          </Button>
        </div>
      )}
      {tooFew && !disabled ? (
        <p role="alert" className="text-destructive text-xs">
          {labels.tooFewWords}
        </p>
      ) : null}
    </div>
  );
}
