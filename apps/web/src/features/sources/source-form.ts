// Catalog-driven source form: which fields a (channel, action, backend) needs, their defaults,
// and the checks that turn a draft into the hub's CreateSourceInput or UpdateSourceInput. Errors
// are message keys with their values, so the form words them in the reader's language.
import {
  type ActionSpec,
  type Backend,
  CHANNEL_CATALOG,
  type Channel,
  CHANNELS,
  CreateSourceInput,
  feedOfSource,
  type ParamSpec,
  type SocialAccount,
  type Source,
  TIKTOK_QUERY_MAX,
  type UpdateSourceInput,
} from '@gomfeed/contracts';

import { isHubError } from '@/data/hub/errors';
import { facebookGroupOf } from '@/lib/facebook-group';

export const EVERY_MIN = 5;
export const EVERY_MAX = 7 * 24 * 60;
export const MAX_ITEMS_MAX = 100;
export const LABEL_MAX = 100;
export const PARAM_MAX = 200;

export interface SourceDraft {
  channel: Channel;
  action: string;
  backend: Backend;
  /** Values of the action's params, keyed by param name. */
  params: Record<string, string>;
  /** Only for a source read with an account; '' while none is chosen. */
  socialAccountId: string;
  /** Text of the number inputs, checked on submit. */
  everyMinutes: string;
  maxItems: string;
  label: string;
}

/**
 * Why a field was refused: a key under `sources.form.errors` and the values its message needs. A
 * choice keeps its raw options, which the sheet shows by their labels.
 */
export type DraftIssue =
  | { key: 'required' | 'wholeNumber' | 'chooseAccount' | 'invalid' }
  | { key: 'atLeast' | 'atMost' | 'tooLong'; values: { n: number } }
  | { key: 'oneOf'; options: readonly string[] };

export type DraftField = 'action' | 'backend' | 'socialAccountId' | 'everyMinutes' | 'maxItems' | 'label' | `param.${string}`;
export type DraftErrors = Partial<Record<DraftField, DraftIssue>>;

export const actionsOf = (channel: Channel): string[] => Object.keys(CHANNEL_CATALOG[channel]);

/** The actions a member may add: all but those only the back office's catalog assigns. */
export const memberActionsOf = (channel: Channel): string[] => actionsOf(channel).filter((action) => !specOf(channel, action)?.systemOnly);

function specOf(channel: Channel, action: string): ActionSpec | undefined {
  const actions: Record<string, ActionSpec> = CHANNEL_CATALOG[channel];
  return Object.hasOwn(actions, action) ? actions[action] : undefined;
}

export const backendsOf = (channel: Channel, action: string): readonly Backend[] => specOf(channel, action)?.backends ?? [];

export const paramsOf = (channel: Channel, action: string): readonly ParamSpec[] => specOf(channel, action)?.params ?? [];

const defaultParams = (channel: Channel, action: string): Record<string, string> =>
  Object.fromEntries(paramsOf(channel, action).map((p) => [p.name, p.default ?? (p.type === 'enum' ? (p.options?.[0] ?? '') : '')]));

type Kept = Pick<SourceDraft, 'everyMinutes' | 'maxItems' | 'label'>;

/** A draft for `action` of `channel` (its first action when unknown), keeping the schedule fields of `keep`. */
export function draftFor(channel: Channel, action?: string, keep?: Kept): SourceDraft {
  const chosen = action !== undefined && specOf(channel, action) ? action : (actionsOf(channel)[0] ?? '');
  return {
    channel,
    action: chosen,
    backend: backendsOf(channel, chosen)[0] ?? 'public',
    params: defaultParams(channel, chosen),
    socialAccountId: '',
    everyMinutes: keep?.everyMinutes ?? '120',
    maxItems: keep?.maxItems ?? '20',
    label: keep?.label ?? '',
  };
}

export const initialDraft = (): SourceDraft => draftFor(CHANNELS[0]);

/** Accounts that can read `channel` through an agent: those of the same platform. */
export const accountsFor = (accounts: readonly SocialAccount[], channel: Channel): SocialAccount[] => accounts.filter((a) => a.platform === channel);

function intIn(text: string, min: number, max: number): number | DraftIssue {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return { key: 'wholeNumber' };
  const n = Number(trimmed);
  if (n < min) return { key: 'atLeast', values: { n: min } };
  if (n > max) return { key: 'atMost', values: { n: max } };
  return n;
}

export type DraftResult = { ok: true; input: CreateSourceInput } | { ok: false; errors: DraftErrors };

/** Checks `draft` against the catalog and the accounts of the workspace. */
export function validateDraft(draft: SourceDraft, accounts: readonly SocialAccount[]): DraftResult {
  const errors: DraftErrors = {};
  const spec = specOf(draft.channel, draft.action);
  if (!spec) return { ok: false, errors: { action: { key: 'invalid' } } };
  if (!spec.backends.includes(draft.backend)) errors.backend = { key: 'invalid' };

  const params: Record<string, string> = {};
  for (const p of spec.params) {
    const raw = draft.params[p.name] ?? '';
    // A Facebook group may be pasted as its whole link; the source keeps only the group part.
    const value = draft.channel === 'facebook' && p.name === 'group' ? facebookGroupOf(raw) : raw.trim();
    if (value === '') {
      if (p.required) errors[`param.${p.name}`] = { key: 'required' };
      continue;
    }
    if (value.length > PARAM_MAX) errors[`param.${p.name}`] = { key: 'tooLong', values: { n: PARAM_MAX } };
    else if (p.type === 'enum' && !(p.options ?? []).includes(value)) errors[`param.${p.name}`] = { key: 'oneOf', options: p.options ?? [] };
    else params[p.name] = value;
  }
  // An account source is read by the agent, which takes fewer params than a source stores.
  if (draft.backend === 'account' && Object.keys(errors).length === 0 && feedOfSource(draft.channel, draft.action, params) === null) {
    const first = spec.params[0];
    const field: DraftField = first ? `param.${first.name}` : 'action';
    errors[field] =
      draft.channel === 'tiktok' && (params.q ?? '').length > TIKTOK_QUERY_MAX ? { key: 'tooLong', values: { n: TIKTOK_QUERY_MAX } } : { key: 'invalid' };
  }

  let socialAccountId: string | undefined;
  if (draft.backend === 'account') {
    const account = accountsFor(accounts, draft.channel).find((a) => a.id === draft.socialAccountId);
    if (!account) errors.socialAccountId = { key: 'chooseAccount' };
    else socialAccountId = account.id;
  }

  const every = intIn(draft.everyMinutes, EVERY_MIN, EVERY_MAX);
  if (typeof every !== 'number') errors.everyMinutes = every;
  const maxItems = intIn(draft.maxItems, 1, MAX_ITEMS_MAX);
  if (typeof maxItems !== 'number') errors.maxItems = maxItems;
  const label = draft.label.trim();
  if (label.length > LABEL_MAX) errors.label = { key: 'tooLong', values: { n: LABEL_MAX } };

  if (Object.keys(errors).length > 0 || typeof every !== 'number' || typeof maxItems !== 'number') return { ok: false, errors };
  const parsed = CreateSourceInput.safeParse({
    channel: draft.channel,
    action: draft.action,
    params,
    backend: draft.backend,
    socialAccountId,
    everyMinutes: every,
    maxItems,
    label: label || undefined,
  });
  // The checks above mirror the schema; a mismatch means the contract changed under the form.
  if (!parsed.success) return { ok: false, errors: { action: { key: 'invalid' } } };
  return { ok: true, input: parsed.data };
}

export interface EditValues {
  everyMinutes: string;
  maxItems: string;
  label: string;
  socialAccountId: string;
}

export const editValuesOf = (source: Source): EditValues => ({
  everyMinutes: String(source.everyMinutes),
  maxItems: String(source.maxItems),
  label: source.label ?? '',
  socialAccountId: source.socialAccountId ?? '',
});

export type PatchResult = { ok: true; patch: UpdateSourceInput | null } | { ok: false; errors: DraftErrors };

/** Only the fields that changed; `patch` is null when nothing did. */
export function buildSourcePatch(source: Source, values: EditValues, accounts: readonly SocialAccount[]): PatchResult {
  const errors: DraftErrors = {};
  const patch: UpdateSourceInput = {};
  const every = intIn(values.everyMinutes, EVERY_MIN, EVERY_MAX);
  if (typeof every !== 'number') errors.everyMinutes = every;
  else if (every !== source.everyMinutes) patch.everyMinutes = every;
  const maxItems = intIn(values.maxItems, 1, MAX_ITEMS_MAX);
  if (typeof maxItems !== 'number') errors.maxItems = maxItems;
  else if (maxItems !== source.maxItems) patch.maxItems = maxItems;
  const label = values.label.trim();
  if (label.length > LABEL_MAX) errors.label = { key: 'tooLong', values: { n: LABEL_MAX } };
  else if ((label || null) !== source.label) patch.label = label || null;
  if (source.backend === 'account' && values.socialAccountId !== (source.socialAccountId ?? '')) {
    const account = accountsFor(accounts, source.channel).find((a) => a.id === values.socialAccountId);
    if (!account) errors.socialAccountId = { key: 'chooseAccount' };
    else patch.socialAccountId = account.id;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, patch: Object.keys(patch).length === 0 ? null : patch };
}

/** Why "Run now" was refused when the user must act on the account: a key under `sources.runRefused`. */
export function runRefusal(error: unknown): 'CHECKPOINT' | 'RATE_LIMITED' | null {
  if (isHubError(error, 'CHECKPOINT')) return 'CHECKPOINT';
  if (isHubError(error, 'RATE_LIMITED')) return 'RATE_LIMITED';
  return null;
}
