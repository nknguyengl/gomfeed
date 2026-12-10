import { ChevronDownIcon, ExternalLinkIcon } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import {
  asUiError,
  type Bridge,
  type Field,
  type Guide,
  type Integrations,
  type IntegrationsChange,
  type Issue,
  type Lang,
  type LlmKind,
  SECRET_FIELDS,
  type UiError,
} from './lib/bridge';
import { STRINGS, type Strings } from './lib/i18n';
import { Buttons, ErrorPanel, Pill } from './steps';

const CARD = 'rounded-xl bg-card ring-1 ring-border ring-inset';
const LLM_KINDS: readonly LlmKind[] = ['ollama', 'anthropic', 'openai_compatible'];
/** The settings of the hub's AI: all removed when it is turned off. */
const LLM_FIELDS: readonly Field[] = [
  'llmKind',
  'llmBaseUrl',
  'llmKey',
  'llmModelClassify',
  'llmModelDetect',
  'llmModelScore',
  'llmModelDraft',
  'llmModelSuggestIndustry',
];
const MORE_MODELS = ['llmModelDetect', 'llmModelScore', 'llmModelDraft', 'llmModelSuggestIndustry'] as const;
/** What the error codes of a save that went wrong say; the settings typed stay for another try. */
const KEEPS_DRAFT = new Set(['INTEGRATIONS_UNDONE', 'CONFIG_CHECK']);

type Values = Partial<Record<Field, string>>;
type S = Strings['server']['integrations'];

const isSecret = (f: Field) => SECRET_FIELDS.includes(f);

/**
 * The change from `saved` to what the window holds: settings that differ, keys typed, keys removed. With
 * the AI off every one of its settings goes; Anthropic takes no address.
 */
export function changeOf(saved: Integrations, draft: Values, keys: Values, clearing: Field[]): IntegrationsChange {
  const kind = (draft.llmKind ?? '') as LlmKind | '';
  const values: Values = {};
  const clear = new Set(clearing);
  const target = (f: Field): string => {
    if (!kind && LLM_FIELDS.includes(f)) return '';
    if (kind === 'anthropic' && f === 'llmBaseUrl') return '';
    return (draft[f] ?? '').trim();
  };
  for (const f of Object.keys({ ...saved.values, ...draft }) as Field[]) {
    if (isSecret(f)) continue;
    const next = target(f);
    if (next !== (saved.values[f] ?? '')) values[f] = next;
  }
  for (const f of SECRET_FIELDS) {
    const typed = (keys[f] ?? '').trim();
    if (!kind && f === 'llmKey') {
      if (saved.keysSet.includes(f)) clear.add(f);
    } else if (typed && !clear.has(f)) {
      values[f] = typed;
    }
  }
  return { values, clear: [...clear] };
}

const isEmpty = (c: IntegrationsChange) => Object.keys(c.values ?? {}).length === 0 && (c.clear ?? []).length === 0;

/**
 * The keys and settings of the services Gomfeed uses (YouTube, mail, the AI for the whole server, and
 * under "advanced" Firecrawl and Serper). Keys never come back to the window: it shows whether each is set,
 * and takes a new one or a removal. Saving has the hub check the settings first; a running Gomfeed
 * restarts with them, and gets the settings before back when it does not start.
 */
export function IntegrationsSection(props: { bridge: Bridge; lang: Lang; reload: string; running: boolean; onSaved: () => void }) {
  const { bridge, lang } = props;
  const s = STRINGS[lang].server.integrations;
  const id = useId();
  const [saved, setSaved] = useState<Integrations | null>(null);
  const [draft, setDraft] = useState<Values>({});
  const [keys, setKeys] = useState<Values>({});
  const [clearing, setClearing] = useState<Field[]>([]);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiError | null>(null);
  const [done, setDone] = useState(false);

  const shown = useRef<string | null>(null);

  // Reading again keeps what is being typed, unless the saved settings changed under it.
  const load = useCallback(async () => {
    try {
      const next = await bridge.integrationsState();
      setSaved(next);
      const values = JSON.stringify(next.values);
      if (values !== shown.current) setDraft(next.values);
      shown.current = values;
    } catch (err) {
      setError(asUiError(err));
    }
  }, [bridge]);

  useEffect(() => {
    void load();
  }, [load, props.reload]);

  // The settings could not be read (the file is not the app's): said here, with the logs to look at.
  if (!saved) {
    if (!error) return null;
    return (
      <section aria-labelledby={`${id}-title`} className={CARD}>
        <div className="flex flex-col gap-2.5 px-4 py-3.5">
          <h2 id={`${id}-title`} className="text-h2 font-semibold tracking-tight">
            {s.title}
          </h2>
          <ErrorPanel error={error} disabled={false} onAction={(a) => {
              setError(null);
              void (a === 'openLogs' ? bridge.openLink('logs') : load());
            }} />
        </div>
      </section>
    );
  }

  const change = changeOf(saved, draft, keys, clearing);
  const kind = (draft.llmKind ?? '') as LlmKind | '';
  const issueOf = (f: Field) => issues.find((i) => i.field === f);
  const edit = (f: Field, value: string) => {
    setDone(false);
    setDraft((d) => ({ ...d, [f]: value }));
  };
  const typeKey = (f: Field, value: string) => {
    setDone(false);
    setKeys((k) => ({ ...k, [f]: value }));
  };
  const toggleClear = (f: Field, on: boolean) => {
    setDone(false);
    setClearing((c) => (on ? [...c, f] : c.filter((x) => x !== f)));
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      const out = await bridge.saveIntegrations(change);
      setIssues(out.issues);
      if (out.issues.length === 0) {
        setKeys({});
        setClearing([]);
        setDone(true);
        await load();
        props.onSaved();
      }
    } catch (err) {
      const e = asUiError(err);
      setError(e);
      setIssues([]);
      // The keys typed are not kept after a failure, the other settings are.
      setKeys({});
      if (!KEEPS_DRAFT.has(e.code)) await load();
    }
    setBusy(false);
  };

  const keyField = (f: Field, label: string) => (
    <KeyField
      key={f}
      s={s}
      label={label}
      set={saved.keysSet.includes(f)}
      value={keys[f] ?? ''}
      clearing={clearing.includes(f)}
      issue={issueOf(f)}
      disabled={busy}
      onType={(v) => typeKey(f, v)}
      onClear={(on) => toggleClear(f, on)}
    />
  );
  const textField = (f: Field, label: string, hint?: string) => (
    <TextField key={f} s={s} label={label} hint={hint} value={draft[f] ?? ''} issue={issueOf(f)} disabled={busy} onChange={(v) => edit(f, v)} />
  );
  const group = (title: string, body: string, set: boolean, guide: Guide, children: ReactNode) => (
    <Group s={s} title={title} body={body} set={set} onGuide={() => void bridge.openLink({ guide })}>
      {children}
    </Group>
  );

  const hasKey = (f: Field) => saved.keysSet.includes(f);
  const advancedIssue = issues.some((i) => i.field === 'firecrawlKey' || i.field === 'serperKey');

  return (
    <section aria-labelledby={`${id}-title`} className={CARD}>
      <div className="px-4 pt-3.5 pb-3">
        <h2 id={`${id}-title`} className="text-h2 font-semibold tracking-tight">
          {s.title}
        </h2>
        <p className="mt-0.5 text-sm text-muted-foreground">{s.body}</p>
      </div>
      <div className="border-t border-subtle [&>*+*]:border-t [&>*+*]:border-subtle">
        {group(s.youtube.title, s.youtube.body, hasKey('youtubeKey'), 'youtube', keyField('youtubeKey', s.key))}
        {group(
          s.mail.title,
          s.mail.body,
          hasKey('resendKey'),
          'mail',
          <>
            {keyField('resendKey', s.key)}
            {textField('mailFrom', s.mail.from, s.mail.fromHint)}
          </>,
        )}
        {group(
          s.llm.title,
          s.llm.body,
          !!saved.values.llmKind,
          'llm',
          <>
            <KindField s={s} value={kind} issue={issueOf('llmKind')} disabled={busy} onChange={(v) => edit('llmKind', v)} />
            {kind && kind !== 'anthropic' && textField('llmBaseUrl', s.llm.baseUrl, s.llm.baseUrlHint)}
            {kind && keyField('llmKey', s.key)}
            {kind && textField('llmModelClassify', s.llm.modelClassify)}
            {kind && (
              <Folded label={s.llm.moreModels} open={MORE_MODELS.some((f) => !!draft[f] || !!issueOf(f))}>
                <p className="text-sm text-muted-foreground">{s.llm.moreModelsHint}</p>
                {MORE_MODELS.map((f) => textField(f, s.llm[modelLabel(f)]))}
              </Folded>
            )}
          </>,
        )}
        <div className="px-4 py-3">
          <Folded label={s.advanced} open={advancedIssue || hasKey('firecrawlKey') || hasKey('serperKey')}>
            <div className="-mx-4 [&>*+*]:border-t [&>*+*]:border-subtle">
              {group(s.firecrawl.title, s.firecrawl.body, hasKey('firecrawlKey'), 'firecrawl', keyField('firecrawlKey', s.key))}
              {group(s.serper.title, s.serper.body, hasKey('serperKey'), 'serper', keyField('serperKey', s.key))}
            </div>
          </Folded>
        </div>
      </div>
      <div className="flex flex-col gap-2.5 border-t border-subtle px-4 py-3.5">
        {error && <ErrorPanel error={error} disabled={busy} onAction={(a) => (a === 'openLogs' ? void bridge.openLink('logs') : setError(null))} />}
        <div aria-live="polite" className="text-sm empty:hidden">
          {busy && <span className="text-muted-foreground">{s.saving}</span>}
          {!busy && issues.length > 0 && <span className="text-err">{s.refused}</span>}
          {!busy && done && <span className="text-muted-foreground">{s.saved}</span>}
        </div>
        {props.running && !isEmpty(change) && !busy && <p className="text-sm text-warn">{s.restartNote}</p>}
        <Buttons>
          <Button disabled={busy || isEmpty(change)} onClick={() => void save()}>
            {busy && <Spinner aria-hidden />}
            {s.save}
          </Button>
        </Buttons>
      </div>
    </section>
  );
}

function modelLabel(f: (typeof MORE_MODELS)[number]) {
  return ({
    llmModelDetect: 'modelDetect',
    llmModelScore: 'modelScore',
    llmModelDraft: 'modelDraft',
    llmModelSuggestIndustry: 'modelSuggestIndustry',
  } as const)[f];
}

/** One service: its name, what it turns on, whether its key is set, how to get one, then its settings. */
function Group(props: { s: S; title: string; body: string; set: boolean; onGuide: () => void; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-3 px-4 py-3.5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 id={id} className="flex items-center gap-2 font-medium">
            {props.title}
            <Pill tone={props.set ? 'ok' : 'off'}>{props.set ? props.s.set : props.s.notSet}</Pill>
          </h3>
          <p className="mt-0.5 text-sm text-muted-foreground">{props.body}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={props.onGuide}>
          {props.s.guide}
          <ExternalLinkIcon data-icon="inline-end" aria-hidden />
        </Button>
      </div>
      {props.children}
    </div>
  );
}

/** A part that starts closed unless something in it is set or wrong. */
function Folded({ label, open, children }: { label: string; open: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) setShown(true);
  }, [open]);
  return (
    <Collapsible open={shown} onOpenChange={setShown} className="flex flex-col gap-3">
      <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="self-start" />}>
        <ChevronDownIcon className={cn('transition-transform duration-200 ease-(--ease)', shown && 'rotate-180')} aria-hidden />
        {label}
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-3">{children}</CollapsibleContent>
    </Collapsible>
  );
}

function IssueText({ s, id, issue }: { s: S; id: string; issue?: Issue }) {
  if (!issue) return null;
  return (
    <p id={id} className="text-sm text-err">
      {s.reasons[issue.reason]}
    </p>
  );
}

function TextField(props: { s: S; label: string; hint?: string; value: string; issue?: Issue; disabled: boolean; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {props.label}
      </label>
      <Input
        id={id}
        className="max-w-md"
        autoComplete="off"
        spellCheck={false}
        value={props.value}
        disabled={props.disabled}
        aria-invalid={props.issue ? true : undefined}
        aria-describedby={props.issue ? `${id}-issue` : props.hint ? `${id}-hint` : undefined}
        onChange={(e) => props.onChange(e.target.value)}
      />
      {props.hint && !props.issue && (
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">
          {props.hint}
        </p>
      )}
      <IssueText s={props.s} id={`${id}-issue`} issue={props.issue} />
    </div>
  );
}

/**
 * A key: never shown, not even the saved one. Set, it offers to replace or remove it; a removal waits for
 * the save and can be undone until then.
 */
function KeyField(props: {
  s: S;
  label: string;
  set: boolean;
  value: string;
  clearing: boolean;
  issue?: Issue;
  disabled: boolean;
  onType: (v: string) => void;
  onClear: (on: boolean) => void;
}) {
  const { s } = props;
  const id = useId();
  const [replacing, setReplacing] = useState(false);
  useEffect(() => {
    if (!props.set) setReplacing(false);
  }, [props.set]);
  const typing = !props.set || replacing || !!props.value;

  if (props.clearing) {
    return (
      <div className="flex items-center gap-3">
        <p className="flex-1 text-sm text-warn">{s.removing}</p>
        <Button variant="ghost" size="sm" disabled={props.disabled} onClick={() => props.onClear(false)}>
          {s.undo}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {props.label}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        {typing ? (
          <Input
            id={id}
            type="password"
            className="max-w-md"
            autoComplete="off"
            spellCheck={false}
            value={props.value}
            disabled={props.disabled}
            aria-invalid={props.issue ? true : undefined}
            aria-describedby={props.issue ? `${id}-issue` : undefined}
            onChange={(e) => props.onType(e.target.value)}
          />
        ) : (
          <span id={id} className="text-sm text-muted-foreground tracking-widest" aria-label={s.set}>
            ••••••••
          </span>
        )}
        {props.set && !typing && (
          <Button variant="outline" size="sm" disabled={props.disabled} onClick={() => setReplacing(true)}>
            {s.replace}
          </Button>
        )}
        {props.set && (
          <Button
            variant="ghost"
            size="sm"
            disabled={props.disabled}
            onClick={() => {
              props.onType('');
              setReplacing(false);
              props.onClear(true);
            }}
          >
            {s.remove}
          </Button>
        )}
      </div>
      <IssueText s={s} id={`${id}-issue`} issue={props.issue} />
    </div>
  );
}

function KindField(props: { s: S; value: LlmKind | ''; issue?: Issue; disabled: boolean; onChange: (v: string) => void }) {
  const { s } = props;
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {s.llm.kind}
      </label>
      <select
        id={id}
        className="h-9 w-full max-w-md rounded-lg border border-input bg-transparent px-3 text-body outline-none hover:border-border-hover focus-visible:border-ring disabled:opacity-50 aria-invalid:border-destructive dark:bg-input/30"
        value={props.value}
        disabled={props.disabled}
        aria-invalid={props.issue ? true : undefined}
        aria-describedby={props.issue ? `${id}-issue` : undefined}
        onChange={(e) => props.onChange(e.target.value)}
      >
        <option value="">{s.llm.kinds.none}</option>
        {LLM_KINDS.map((k) => (
          <option key={k} value={k}>
            {s.llm.kinds[k]}
          </option>
        ))}
      </select>
      <IssueText s={s} id={`${id}-issue`} issue={props.issue} />
    </div>
  );
}
