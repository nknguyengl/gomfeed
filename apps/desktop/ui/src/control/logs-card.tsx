import { type ReactNode, type Ref, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import { asUiError, type Lang, type LogLevel, type LogLine, type UiError } from '../lib/bridge';
import { errorText, useStrings } from '../lib/i18n';
import { DetailsDisclosure } from '../steps';
import { type DiagnosticActions, DiagnosticBundle } from './diagnostic-bundle';

const CARD = 'rounded-xl bg-card ring-1 ring-border ring-inset';
const LEVELS: readonly LogLevel[] = ['info', 'warn', 'error'];
/** As many lines as the panel shows usefully; the logs folder holds the rest. */
const LOG_LIMIT = 300;
/** How close to the bottom the logs must be read to follow new lines. */
const STICK_PX = 24;

/**
 * The recent log lines, for whoever helps: folded at first, read only while open, every `pollMs`, at the
 * level chosen. The view follows new lines while it is at the bottom; the copy button gives every line
 * shown with its full time and its source.
 */
export function LogsCard(props: {
  /** Reads the newest `limit` lines at `level` or worse, oldest first. A new function reads again. */
  read: (level: LogLevel, limit: number) => Promise<LogLine[]>;
  lang: Lang;
  pollMs: number;
  /** What the lines are, under the title. */
  body: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Saves these logs and the state of things as a file for whoever helps. */
  diagnostics: DiagnosticActions;
  /** Buttons before the level filter, such as going back to every part. */
  tools?: ReactNode;
  /** The box of lines, to move the focus into it. */
  boxRef?: Ref<HTMLDivElement>;
}) {
  const { read, open } = props;
  const s = useStrings();
  const st = s.server.status;
  const id = useId();
  const [level, setLevel] = useState<LogLevel>('info');
  const [lines, setLines] = useState<LogLine[] | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  // New lines keep the view at the bottom only while it was there: reading back is never interrupted.
  const stick = useRef(true);

  useEffect(() => {
    if (!open) return;
    let live = true;
    const once = async () => {
      try {
        const next = await read(level, LOG_LIMIT);
        if (live) {
          setLines(next);
          setError(null);
        }
      } catch (err) {
        if (live) setError(asUiError(err));
      }
    };
    void once();
    const timer = window.setInterval(() => {
      if (!document.hidden) void once();
    }, props.pollMs);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [read, level, props.pollMs, open]);

  // Other lines asked for, or the card opened again: the view starts at the newest.
  useLayoutEffect(() => {
    stick.current = true;
  }, [read, open]);

  useLayoutEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines, open]);

  const boxRef = props.boxRef;
  const setBox = useCallback(
    (el: HTMLDivElement | null) => {
      box.current = el;
      if (typeof boxRef === 'function') boxRef(el);
      else if (boxRef) boxRef.current = el;
    },
    [boxRef],
  );

  const time = new Intl.DateTimeFormat(props.lang === 'vi' ? 'vi-VN' : 'en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const stamp = new Intl.DateTimeFormat(props.lang === 'vi' ? 'vi-VN' : 'en-GB', { dateStyle: 'medium', timeStyle: 'medium' });
  const text = (lines ?? []).map((l) => `${new Date(l.at).toISOString()} [${l.source}] ${l.level} ${l.text}`).join('\n');

  return (
    <section aria-labelledby={`${id}-logs`} className={cn(CARD, 'overflow-hidden')}>
      <div className="px-4 pt-3.5 pb-3">
        <h2 id={`${id}-logs`} className="text-h2 font-semibold tracking-tight">
          {st.logsTitle}
        </h2>
        <p className="mt-0.5 text-sm text-muted-foreground">{props.body}</p>
        <DiagnosticBundle {...props.diagnostics} lang={props.lang} />
      </div>
      <DetailsDisclosure detail={text} copyLabel={st.logsCopy} open={open} onOpenChange={props.onOpenChange} className="px-4 pb-3">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-end gap-2">
            {props.tools}
            <ToggleGroup
              aria-label={st.filterLabel}
              size="sm"
              variant="outline"
              spacing={0}
              value={[level]}
              onValueChange={(value: unknown[]) => {
                const next = value[0];
                if (typeof next === 'string' && (LEVELS as readonly string[]).includes(next)) setLevel(next as LogLevel);
              }}
            >
              {LEVELS.map((l) => (
                <ToggleGroupItem key={l} value={l}>
                  {st.filters[l]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
          <div
            ref={setBox}
            role="log"
            aria-label={st.logsLabel}
            tabIndex={0}
            onScroll={(e) => {
              const el = e.currentTarget;
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
            }}
            className="selectable h-[232px] overflow-auto rounded-lg bg-muted/40 px-3 py-2 font-mono text-xs leading-[1.75] whitespace-pre-wrap text-muted-foreground outline-none [overflow-wrap:anywhere] focus-visible:focus-mark"
          >
            {error && <p className="text-err">{errorText(s, error.key)}</p>}
            {!error && lines?.length === 0 && <p>{st.empty[level]}</p>}
            {lines?.map((line, i) => (
              <div
                key={`${line.at}-${i}`}
                data-level={line.level}
                className={cn(line.level === 'warn' && 'text-warn', line.level === 'error' && 'text-err')}
              >
                <span className="text-subtle" title={stamp.format(line.at)}>
                  {time.format(line.at)}
                </span>{' '}
                [{st.sources[line.source]}] {line.text}
              </div>
            ))}
          </div>
        </div>
      </DetailsDisclosure>
    </section>
  );
}
