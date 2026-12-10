import { CheckIcon, ExternalLinkIcon, EyeIcon, EyeOffIcon, UploadIcon } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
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
  type KeyCheck,
  type LlmKind,
  SECRET_FIELDS,
  type UiError,
} from '../lib/bridge';
import { errorText, fill, type Strings, useStrings } from '../lib/i18n';
import { ErrorPanel, Pill } from '../steps';
import { Savebar } from './savebar';
import { helpId, SettingRow } from './setting-row';
import { TabActions, TabFoot } from './shell';

const CARD = 'overflow-hidden rounded-xl bg-card ring-1 ring-border ring-inset';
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
/** The models of single tasks: each falls back to the sorting model when left empty. */
const MORE_MODELS = ['llmModelDetect', 'llmModelScore', 'llmModelDraft', 'llmModelSuggestIndustry'] as const;
/** The hub's variable each setting is (`integrations::Field::var`), shown next to its name. */
const VARS: Record<Field, string> = {
  youtubeKey: 'HUB_YOUTUBE_API_KEY',
  resendKey: 'HUB_RESEND_API_KEY',
  mailFrom: 'HUB_MAIL_FROM',
  llmKind: 'HUB_LLM_KIND',
  llmBaseUrl: 'HUB_LLM_BASE_URL',
  llmKey: 'HUB_LLM_API_KEY',
  llmModelClassify: 'HUB_LLM_MODEL_CLASSIFY',
  llmModelDetect: 'HUB_LLM_MODEL_DETECT',
  llmModelScore: 'HUB_LLM_MODEL_SCORE',
  llmModelDraft: 'HUB_LLM_MODEL_DRAFT',
  llmModelSuggestIndustry: 'HUB_LLM_MODEL_SUGGEST_INDUSTRY',
  firecrawlKey: 'HUB_FIRECRAWL_API_KEY',
  serperKey: 'HUB_SERPER_API_KEY',
};
/** What the error codes of a save that went wrong say; the settings typed stay for another try. */
const KEEPS_DRAFT = new Set(['INTEGRATIONS_UNDONE', 'CONFIG_CHECK']);

type Values = Partial<Record<Field, string>>;
type S = Strings['server']['integrations'];
type Checking = null | 'checking' | KeyCheck;
interface Imported {
  count: number;
  skipped: string[];
}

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

/** How many settings a change touches: each counted once, set or removed. */
export const changeCount = (c: IntegrationsChange) => new Set([...Object.keys(c.values ?? {}), ...(c.clear ?? [])]).size;

/** The part of a change the AI's key check needs: the other services' keys stay in the window. */
function llmPart(c: IntegrationsChange): IntegrationsChange {
  const values: Values = {};
  for (const [f, v] of Object.entries(c.values ?? {}) as [Field, string][]) if (LLM_FIELDS.includes(f)) values[f] = v;
  return { values, clear: (c.clear ?? []).filter((f) => LLM_FIELDS.includes(f)) };
}

/**
 * The keys and settings of the services Gomfeed uses, one card each: the AI for the whole server,
 * YouTube, mail, Firecrawl and Serper. Keys never come back to the window: it shows whether each is set,
 * and takes a new one or a removal. A `.env` file fills the settings in without saving them. Saving has
 * the hub check the settings first; a running Gomfeed restarts with them, and gets the settings before
 * back when it does not start.
 */
export function EnvTab(props: { bridge: Bridge; reload: string; running: boolean; onSaved: () => void }) {
  const { bridge } = props;
  const strings = useStrings();
  const s = strings.server.integrations;
  const [saved, setSaved] = useState<Integrations | null>(null);
  const [draft, setDraft] = useState<Values>({});
  const [keys, setKeys] = useState<Values>({});
  const [clearing, setClearing] = useState<Field[]>([]);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiError | null>(null);
  const [check, setCheck] = useState<Checking>(null);
  const [imported, setImported] = useState<Imported | null>(null);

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

  const openLogs = () => void bridge.openLink('logs');

  // The settings could not be read (the file is not the app's): said here, with the logs to look at.
  if (!saved) {
    if (!error) return null;
    return (
      <div className={cn(CARD, 'px-4 py-3.5')}>
        <ErrorPanel
          error={error}
          disabled={false}
          onAction={(a) => {
            setError(null);
            if (a === 'openLogs') openLogs();
            else void load();
          }}
        />
      </div>
    );
  }

  const change = changeOf(saved, draft, keys, clearing);
  const count = changeCount(change);
  const kind = (draft.llmKind ?? '') as LlmKind | '';
  const issueOf = (f: Field) => issues.find((i) => i.field === f);
  const hasKey = (f: Field) => saved.keysSet.includes(f);
  // A change of the AI's settings makes the last key check stale.
  const touched = (f: Field) => {
    if (LLM_FIELDS.includes(f)) setCheck(null);
  };
  const edit = (f: Field, value: string) => {
    touched(f);
    setDraft((d) => ({ ...d, [f]: value }));
  };
  const typeKey = (f: Field, value: string) => {
    touched(f);
    setKeys((k) => ({ ...k, [f]: value }));
  };
  const toggleClear = (f: Field, on: boolean) => {
    touched(f);
    setClearing((c) => (on ? [...c, f] : c.filter((x) => x !== f)));
  };

  const discard = () => {
    setDraft(saved.values);
    setKeys({});
    setClearing([]);
    setIssues([]);
    setError(null);
    setCheck(null);
    setImported(null);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await bridge.saveIntegrations(change);
      setIssues(out.issues);
      if (out.issues.length === 0) {
        setKeys({});
        setClearing([]);
        setImported(null);
        toast.success(s.saved);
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

  const checkKey = async () => {
    setCheck('checking');
    try {
      setCheck(await bridge.checkLlmKey(llmPart(change)));
    } catch (err) {
      setCheck(null);
      toast.error(errorText(strings, asUiError(err).key));
    }
  };

  // The file's settings become unsaved changes, its keys typed ones: nothing is saved before Save.
  const importFile = async () => {
    try {
      const got = await bridge.importEnvFile();
      if (!got) return;
      const entries = Object.entries(got.values) as [Field, string][];
      setDraft((d) => ({ ...d, ...Object.fromEntries(entries.filter(([f]) => !isSecret(f))) }));
      setKeys((k) => ({ ...k, ...Object.fromEntries(entries.filter(([f]) => isSecret(f))) }));
      setClearing((c) => c.filter((f) => !(f in got.values)));
      setIssues([]);
      setCheck(null);
      setImported({ count: entries.length, skipped: got.skipped });
    } catch (err) {
      toast.error(errorText(strings, asUiError(err).key));
    }
  };

  const keyRow = (f: Field) => (
    <KeyRow
      key={f}
      s={s}
      field={f}
      label={s.key}
      help={s.help[f as keyof S['help']]}
      set={hasKey(f)}
      value={keys[f] ?? ''}
      clearing={clearing.includes(f)}
      issue={issueOf(f)}
      disabled={busy}
      onType={(v) => typeKey(f, v)}
      onClear={(on) => toggleClear(f, on)}
    />
  );
  const textRow = (f: Field, label: string, help?: string) => (
    <TextRow key={f} s={s} field={f} label={label} help={help} value={draft[f] ?? ''} issue={issueOf(f)} disabled={busy} onChange={(v) => edit(f, v)} />
  );
  const card = (title: string, body: string, set: boolean, guide: Guide, children: ReactNode, extra?: { actions?: ReactNode; note?: ReactNode }) => (
    <Card s={s} title={title} body={body} set={set} onGuide={() => void bridge.openLink({ guide })} actions={extra?.actions} note={extra?.note}>
      {children}
    </Card>
  );

  const checking = check === 'checking';
  const checkNote =
    check && check !== 'checking' ? (
      <span className={check.ok ? 'text-ok' : 'text-err'}>{check.ok ? s.check.ok : s.check.codes[check.code]}</span>
    ) : checking ? (
      <span className="text-muted-foreground">{s.check.checking}</span>
    ) : null;

  return (
    <>
      <TabActions>
        <Button variant="outline" disabled={busy} onClick={() => void importFile()}>
          <UploadIcon data-icon="inline-start" aria-hidden />
          {s.import.button}
        </Button>
      </TabActions>
      <div aria-live="polite" className="flex flex-col gap-1 text-sm empty:hidden">
        {issues.length > 0 && <p className="text-err">{s.refused}</p>}
        {imported && (
          <p>
            {imported.count > 0 ? fill(s.import.got, { count: imported.count }) : s.import.none}
            {imported.skipped.length > 0 && ` ${fill(s.import.skipped, { names: imported.skipped.join(', ') })}`}
          </p>
        )}
      </div>
      {error && <ErrorPanel error={error} disabled={busy} onAction={(a) => (a === 'openLogs' ? openLogs() : setError(null))} />}
      {card(
        s.llm.title,
        s.llm.body,
        !!saved.values.llmKind,
        'llm',
        <>
          <KindRow s={s} value={kind} issue={issueOf('llmKind')} disabled={busy} onChange={(v) => edit('llmKind', v)} />
          {kind && kind !== 'anthropic' && textRow('llmBaseUrl', s.llm.baseUrl, s.llm.baseUrlHint)}
          {kind && keyRow('llmKey')}
          {kind && textRow('llmModelClassify', s.llm.modelClassify, s.help.llmModelClassify)}
          {kind && MORE_MODELS.map((f) => textRow(f, s.llm[modelLabel(f)], s.llm.moreModelsHint))}
        </>,
        {
          actions: (
            <Button variant="outline" size="sm" disabled={!kind || busy || checking} onClick={() => void checkKey()}>
              {checking ? <Spinner aria-hidden /> : <CheckIcon data-icon="inline-start" aria-hidden />}
              {s.check.button}
            </Button>
          ),
          note: checkNote,
        },
      )}
      {card(s.youtube.title, s.youtube.body, hasKey('youtubeKey'), 'youtube', keyRow('youtubeKey'))}
      {card(
        s.mail.title,
        s.mail.body,
        hasKey('resendKey'),
        'mail',
        <>
          {keyRow('resendKey')}
          {textRow('mailFrom', s.mail.from, s.mail.fromHint)}
        </>,
      )}
      {card(s.firecrawl.title, s.firecrawl.body, hasKey('firecrawlKey'), 'firecrawl', keyRow('firecrawlKey'))}
      {card(s.serper.title, s.serper.body, hasKey('serperKey'), 'serper', keyRow('serperKey'))}
      <TabFoot>
        <Savebar count={count} restarts={props.running} busy={busy} onDiscard={discard} onSave={() => void save()} />
      </TabFoot>
    </>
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

/**
 * One service: its name, whether its key is set, what it turns on, how to get a key and its own actions,
 * then a row per setting. A line under the head says what its last action found.
 */
function Card(props: { s: S; title: string; body: string; set: boolean; onGuide: () => void; actions?: ReactNode; note?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section role="group" aria-labelledby={id} className={CARD}>
      <div className="flex items-start gap-3 border-b border-subtle px-4 pt-3.5 pb-3">
        <div className="min-w-0 flex-1">
          <h2 id={id} className="flex items-center gap-2 text-sm font-semibold">
            {props.title}
            <Pill tone={props.set ? 'ok' : 'off'}>{props.set ? props.s.set : props.s.notSet}</Pill>
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{props.body}</p>
          <p aria-live="polite" className="mt-1.5 text-sm empty:hidden">
            {props.note}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="ghost" size="sm" onClick={props.onGuide}>
            {props.s.guide}
            <ExternalLinkIcon data-icon="inline-end" aria-hidden />
          </Button>
          {props.actions}
        </div>
      </div>
      <div className="[&>*+*]:border-t [&>*+*]:border-subtle">{props.children}</div>
    </section>
  );
}

const issueId = (id: string) => `${id}-issue`;

function IssueText({ s, id, issue }: { s: S; id: string; issue?: Issue }) {
  if (!issue) return null;
  return (
    <p id={issueId(id)} className="text-sm text-err">
      {s.reasons[issue.reason]}
    </p>
  );
}

/** The control's description: what is wrong with it, else its help line. */
const describedBy = (id: string, issue?: Issue, help?: string) => (issue ? issueId(id) : help ? helpId(id) : undefined);

function TextRow(props: { s: S; field: Field; label: string; help?: string; value: string; issue?: Issue; disabled: boolean; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <SettingRow id={id} label={props.label} name={VARS[props.field]} help={props.help}>
      <Input
        id={id}
        className="font-mono"
        autoComplete="off"
        spellCheck={false}
        value={props.value}
        disabled={props.disabled}
        aria-invalid={props.issue ? true : undefined}
        aria-describedby={describedBy(id, props.issue, props.help)}
        onChange={(e) => props.onChange(e.target.value)}
      />
      <IssueText s={props.s} id={id} issue={props.issue} />
    </SettingRow>
  );
}

/**
 * A key: the saved one is never shown, only that it is set, with a way to replace or remove it; a
 * removal waits for the save and can be undone until then. A key being typed can be shown to check it.
 */
function KeyRow(props: {
  s: S;
  field: Field;
  label: string;
  help?: string;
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
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!props.set) setReplacing(false);
  }, [props.set]);
  const typing = !props.set || replacing || !!props.value;
  useEffect(() => {
    if (!typing) setVisible(false);
  }, [typing]);

  let control: ReactNode;
  if (props.clearing) {
    control = (
      <div className="flex items-center gap-3">
        <p id={id} className="flex-1 text-sm text-warn">
          {s.removing}
        </p>
        <Button variant="ghost" size="sm" disabled={props.disabled} onClick={() => props.onClear(false)}>
          {s.undo}
        </Button>
      </div>
    );
  } else {
    control = (
      <div className="flex items-center gap-2">
        {typing ? (
          <>
            <Input
              id={id}
              type={visible ? 'text' : 'password'}
              className="min-w-0 flex-1 font-mono"
              autoComplete="off"
              spellCheck={false}
              value={props.value}
              disabled={props.disabled}
              aria-invalid={props.issue ? true : undefined}
              aria-describedby={describedBy(id, props.issue, props.help)}
              onChange={(e) => props.onType(e.target.value)}
            />
            <Button
              variant="outline"
              size="icon"
              aria-label={visible ? s.hide : s.show}
              aria-controls={id}
              disabled={props.disabled}
              onClick={() => setVisible((v) => !v)}
            >
              {visible ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
            </Button>
          </>
        ) : (
          <span id={id} className="flex-1 text-sm tracking-widest text-muted-foreground" aria-label={s.set}>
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
    );
  }
  return (
    <SettingRow id={id} label={props.label} name={VARS[props.field]} help={props.help}>
      {control}
      <IssueText s={s} id={id} issue={props.issue} />
    </SettingRow>
  );
}

function KindRow(props: { s: S; value: LlmKind | ''; issue?: Issue; disabled: boolean; onChange: (v: string) => void }) {
  const { s } = props;
  const id = useId();
  return (
    <SettingRow id={id} label={s.llm.kind} name={VARS.llmKind} help={s.help.llmKind}>
      <select
        id={id}
        className="h-9 w-full rounded-lg border border-input bg-transparent px-3 text-body outline-none hover:border-border-hover focus-visible:border-ring disabled:opacity-50 aria-invalid:border-destructive dark:bg-input/30"
        value={props.value}
        disabled={props.disabled}
        aria-invalid={props.issue ? true : undefined}
        aria-describedby={describedBy(id, props.issue, s.help.llmKind)}
        onChange={(e) => props.onChange(e.target.value)}
      >
        <option value="">{s.llm.kinds.none}</option>
        {LLM_KINDS.map((k) => (
          <option key={k} value={k}>
            {s.llm.kinds[k]}
          </option>
        ))}
      </select>
      <IssueText s={s} id={id} issue={props.issue} />
    </SettingRow>
  );
}
