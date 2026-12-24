'use client';

import {
  AUTHOR_COOLDOWN_DAYS,
  BUDGET_HORIZON_HOURS,
  type DecideInput,
  DRAFT_MAX_LENGTH,
  type DraftEditInput,
  EXCLUDE_KEYWORD_MIN_WORDS,
  isWritePlatform,
  type Lead,
  type PostAccount,
} from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDownIcon, CopyIcon, ExternalLinkIcon, InfoIcon, SquareCheckIcon, TriangleAlertIcon, XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { ConfirmDialog } from '@/components/app/confirm-dialog';
import { ErrorDetailsToggle } from '@/components/app/error-details';
import { FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { TagInput } from '@/components/app/tag-input';
import { Alert, AlertDescription } from '@/components/reui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useHubFetcher } from '@/data/data-source-context';
import { isHubError } from '@/data/hub/errors';
import { decideLead, editDraft } from '@/data/hub/leads';
import { addExcludeKeywords, EXCLUDE_KEYWORDS_MAX } from '@/data/hub/topics';
import { leadExclusionsQuery, leadSettingsQuery, leadsKey, meQuery, postAccountsQuery } from '@/data/queries';
import { errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { useChannelName } from '@/lib/source-display';
import { useCan } from '@/lib/permissions';
import { isWebUrl } from '@/lib/web-url';
import { useAppAdapter } from '@/providers/app-adapter';

import { applyLead } from './lead-cache';
import { DraftConflictDialog, DraftMeta, useDraftEditor } from './lead-draft-editor';
import { APPROVABLE_STATUSES, OPEN_STATUSES, POSTABLE_BY_HAND_STATUSES } from './lead-holder';
import type { WorkspaceMembers } from './lead-members';

/** The toast once the hub took the decision. */
const DECIDED_MESSAGE: Record<DecideInput['action'], 'approved' | 'skipped' | 'postedManually'> = {
  approve: 'approved',
  skip: 'skipped',
  posted_manually: 'postedManually',
};

/** Refusals of an approval the member can act on, told with what to do next. */
const EXPLAINED = ['BUDGET_EXHAUSTED', 'DUPLICATE', 'WRITES_OFF'] as const;
export const SKIP_REASON_MAX_LENGTH = 500;
/** How much of the post the Skip dialog quotes, to pick exclude keywords from. */
const EXCERPT_MAX_LENGTH = 280;

function accountLabel(account: PostAccount, via: string): string {
  return `${account.handle}${account.label ? ` — ${account.label}` : ''} (${via})`;
}

/** Text the member set aside to load the latest draft: theirs to copy from, then drop. */
function AsideText({ text, onDrop }: { text: string; onDrop: () => void }) {
  const t = useTranslations('leads.decision');
  return (
    <Alert variant="info">
      <InfoIcon aria-hidden />
      <AlertDescription className="flex w-full flex-col items-stretch gap-2">
        <span>{t('aside')}</span>
        <Textarea readOnly value={text} rows={4} aria-label={t('asideLabel')} className="text-foreground resize-none" />
        <div>
          <Button type="button" variant="outline" onClick={onDrop}>
            {t('dropAside')}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

function ReadOnlyDraft({ lead, members, label }: { lead: Lead; members: WorkspaceMembers; label: string }) {
  const t = useTranslations('leads.decision');
  if (!lead.draft) return <p className="text-muted-foreground text-sm">{t('noDraft')}</p>;
  return (
    <div className="flex flex-col gap-1.5">
      <Textarea readOnly value={lead.draft.text} rows={6} aria-label={label} className="resize-none" />
      <DraftMeta draft={lead.draft} members={members} />
    </div>
  );
}

export interface LeadDecisionProps {
  ws: string;
  lead: Lead;
  /** The signed-in member's id in this workspace. */
  me: string | null;
  members: WorkspaceMembers;
}

/**
 * The draft of a lead and the decision on it: edit and save the text, pick the account to post
 * with, approve or skip. Without `draft:edit` or `draft:approve` the draft is read-only. A lead
 * that changes under unsaved text asks what to do with it, never overwrites it.
 *
 * Posting by hand (copy the draft, open the post, mark it posted) takes the place of Approve when
 * the member has no account on the lead's channel, or Gomfeed never posts on it (TikTok), and sits
 * in a secondary menu when they do.
 */
export function LeadDecision({ ws, lead, me, members }: LeadDecisionProps) {
  const t = useTranslations('leads.decision');
  const tCommon = useTranslations('common');
  const tStates = useTranslations('states');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const channelName = useChannelName();
  const tForms = useTranslations('forms');
  const canEdit = useCan('draft:edit');
  const canApprove = useCan('draft:approve');
  const canConfigure = useCan('lead:configure');
  const { leave } = useAppAdapter();
  const userId = useQuery(meQuery(fetcher)).data?.user.id ?? null;
  const open = OPEN_STATUSES.has(lead.status);
  const draft = useDraftEditor(lead, userId ? { userId, ws, leadId: lead.id } : null, canEdit && open, !open);
  const { editor } = draft;
  const [conflict, setConflict] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [skipOpen, setSkipOpen] = useState(false);
  const [reason, setReason] = useState('');
  // "Not a lead" in the Skip dialog, and the exclude keywords added with it (`lead:configure` only).
  const [notALead, setNotALead] = useState(false);
  const [excludeWords, setExcludeWords] = useState<string[]>([]);
  // The words of the skip in flight, saved once the hub took it.
  const skipExcludes = useRef<string[]>([]);
  // The text last put on the clipboard: typing after copying asks for a fresh copy.
  const [copiedText, setCopiedText] = useState<string | null>(null);

  // A channel Gomfeed only reads is answered by hand: no account can post on it.
  const handOnly = !isWritePlatform(lead.item.channel);
  const accounts = useQuery({ ...postAccountsQuery(fetcher, ws), enabled: canApprove && !handOnly });
  const usable = handOnly ? [] : (accounts.data?.items ?? []).filter((a) => a.platform === lead.item.channel);
  const selected = usable.find((a) => a.id === accountId) ?? usable[0];
  const author = lead.item.author ?? tCommon('anonymous');
  const draftLabel = t('label', { author });

  const accepted = async (updated: Lead, message: string) => {
    toast(message);
    draft.reset(updated);
    setConflict(false);
    await applyLead(qc, fetcher, ws, updated);
  };
  // A refused write was a race: read the lead again first, so the choice offered is against it.
  const refused = async (error: Error) => {
    if (!isHubError(error, 'CONFLICT')) return;
    setSkipOpen(false);
    await qc.invalidateQueries({ queryKey: leadsKey(ws) }, { cancelRefetch: false });
    setConflict(true);
  };
  const save = useMutation({
    mutationFn: (body: DraftEditInput) => editDraft(fetcher, ws, lead.id, body),
    onSuccess: (updated) => accepted(updated, t('saved')),
    onError: refused,
  });
  const closeSkip = () => {
    setSkipOpen(false);
    setReason('');
    setNotALead(false);
    setExcludeWords([]);
  };
  const openSettings = () => ({ label: t('openSettings'), onClick: () => leave(`/w/${ws}/settings/topics`) });
  // Saved after the skip, never with it: the lead stays skipped when this fails, and Settings can redo it.
  const keepOut = useMutation({
    mutationFn: (words: string[]) => addExcludeKeywords(fetcher, ws, words),
    onSuccess: ({ settings, left }) => {
      qc.setQueryData(leadSettingsQuery(fetcher, ws).queryKey, settings);
      void qc.invalidateQueries({ queryKey: leadExclusionsQuery(fetcher, ws).queryKey });
      // The saved list is full: the words that did not fit are named, never lost without a word.
      if (left.length > 0) toast.error(t('excludeListFull', { max: EXCLUDE_KEYWORDS_MAX, words: left.join(', ') }), { action: openSettings() });
    },
    onError: () => {
      toast.error(t('excludeSaveFailed'), { action: openSettings() });
    },
  });
  const decide = useMutation({
    mutationFn: (body: DecideInput) => decideLead(fetcher, ws, lead.id, body),
    onSuccess: async (updated, body) => {
      const words = body.action === 'skip' ? skipExcludes.current : [];
      skipExcludes.current = [];
      closeSkip();
      await accepted(updated, body.action === 'skip' && body.kind === 'not_a_lead' ? t('notALead') : t(DECIDED_MESSAGE[body.action], { author }));
      if (words.length > 0) keepOut.mutate(words);
    },
    onError: refused,
  });
  const confirmSkip = () => {
    skipExcludes.current = notALead && canConfigure ? excludeWords : [];
    decide.mutate({
      action: 'skip',
      version: editor.baseVersion,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
      ...(notALead ? { kind: 'not_a_lead' as const } : {}),
    });
  };

  const errorText = (error: Error) => {
    const code = EXPLAINED.find((c) => isHubError(error, c));
    if (!code) return describe(error);
    return t(`refusal.${code}`, { hours: BUDGET_HORIZON_HOURS, days: AUTHOR_COOLDOWN_DAYS });
  };
  const pending = save.isPending || decide.isPending;
  // A refused skip shows inside its dialog; a conflict gets its own notice.
  const failure = [save.error, skipOpen ? null : decide.error].find((e) => e && !isHubError(e, 'CONFLICT'));
  const copyDraft = () => {
    const text = editor.text;
    // No clipboard outside a secure context (a hub reached over plain http on the LAN).
    if (typeof navigator.clipboard?.writeText !== 'function') {
      toast.error(t('manual.copyFailed'));
      return;
    }
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopiedText(text);
        toast(t('manual.copiedToast'));
      },
      () => toast.error(t('manual.copyFailed')),
    );
  };
  const resolve = (choice: () => void) => {
    choice();
    setConflict(false);
  };

  if (!canEdit && !canApprove) return <ReadOnlyDraft lead={lead} members={members} label={draftLabel} />;

  // A failed post can be approved again as it is; its draft and the skip stay closed.
  const retry = lead.status === 'failed' && canApprove;
  if (!open && !retry) {
    return (
      <div className="flex flex-col gap-3">
        <ReadOnlyDraft lead={lead} members={members} label={draftLabel} />
        {editor.dirty ? (
          <Alert variant="warning">
            <TriangleAlertIcon aria-hidden />
            <AlertDescription className="flex w-full flex-col items-stretch gap-2">
              <span>{t('closed', { status: tStates(`leadStatus.${lead.status}`) })}</span>
              <Textarea readOnly value={editor.text} rows={4} aria-label={t('unsavedLabel')} className="text-foreground resize-none" />
              <div>
                <Button type="button" variant="outline" onClick={draft.discardMine}>
                  {t('discardUnsaved')}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : null}
        {draft.aside !== null ? <AsideText text={draft.aside} onDrop={draft.dropAside} /> : null}
      </div>
    );
  }

  const heldByOther = lead.assignee !== null && lead.assignee !== me && !canConfigure;
  const mayAct = !heldByOther && !draft.stale && !pending;
  const trimmed = editor.text.trim();
  const tooLong = editor.text.length > DRAFT_MAX_LENGTH;
  const manualFirst = handOnly || (accounts.isSuccess && usable.length === 0);
  const copied = copiedText !== null && copiedText === editor.text;
  const postUrl = isWebUrl(lead.item.url) ? lead.item.url : null;
  const mayMarkPosted = mayAct && POSTABLE_BY_HAND_STATUSES.has(lead.status) && trimmed !== '' && !tooLong;
  const markPosted = () =>
    decide.mutate({ action: 'posted_manually', version: editor.baseVersion, ...(canEdit && editor.dirty ? { text: editor.text } : {}) });
  const marking = decide.isPending && decide.variables.action === 'posted_manually';
  const approving = decide.isPending && decide.variables.action === 'approve';
  const holderName = lead.assignee ? (members.nameOf(lead.assignee) ?? t(members.loaded ? 'formerMember' : 'aMember')) : '';

  return (
    <div className="flex flex-col gap-3">
      <DraftConflictDialog
        open={draft.stale}
        refused={conflict}
        onKeepMine={() => resolve(draft.keepMine)}
        onLoadLatest={() => resolve(draft.loadLatest)}
        onDiscard={() => resolve(draft.discardMine)}
      />
      {conflict && !draft.stale ? (
        <Alert variant="warning">
          <TriangleAlertIcon aria-hidden />
          <AlertDescription>{t('conflict.refused')}</AlertDescription>
          <Button type="button" variant="ghost" size="icon" className="col-start-3 row-start-1" aria-label={tCommon('close')} onClick={() => setConflict(false)}>
            <XIcon aria-hidden />
          </Button>
        </Alert>
      ) : null}
      {heldByOther ? (
        <Alert variant="warning" role="status">
          <InfoIcon aria-hidden />
          <AlertDescription>{t('heldByOther', { name: holderName })}</AlertDescription>
        </Alert>
      ) : null}
      {draft.replaced ? (
        <Alert variant="warning" role="status">
          <InfoIcon aria-hidden />
          <AlertDescription className="flex w-full flex-col items-start gap-2">
            {t('replaced')}
            <Button type="button" variant="outline" onClick={draft.confirmRead}>
              {t('replacedRead')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {draft.aside !== null ? <AsideText text={draft.aside} onDrop={draft.dropAside} /> : null}
      {editor.restored ? (
        <p className="text-muted-foreground text-xs" role="status">
          {t('restored')}
        </p>
      ) : null}
      <FormField
        label={t('draft')}
        error={tooLong ? t('tooLong', { max: DRAFT_MAX_LENGTH }) : undefined}
        description={
          <>
            {t('length', { length: editor.text.length, max: DRAFT_MAX_LENGTH })}
            {editor.dirty ? ` · ${t('unsaved')}` : null}
          </>
        }
      >
        {(control) => (
          <Textarea
            {...control}
            value={editor.text}
            readOnly={!canEdit || heldByOther || retry}
            onChange={(e) => draft.type(e.target.value)}
            rows={8}
            placeholder={lead.draft ? undefined : t('placeholder')}
            className="resize-y"
          />
        )}
      </FormField>
      {lead.draft ? <DraftMeta draft={lead.draft} members={members} /> : null}
      {canApprove ? (
        <FormField label={t('postAs')}>
          {(control) =>
            handOnly ? (
              <span id={control.id} className="text-muted-foreground text-xs">
                {t('handOnly', { channel: channelName(lead.item.channel) })}
              </span>
            ) : accounts.isError ? (
              <span id={control.id} className="text-destructive flex flex-col items-start gap-1 text-xs" role="alert">
                {t('accountsFailed', { error: describe(accounts.error) })}
                <ErrorDetailsToggle details={errorDetailsOf(accounts.error) ?? {}} />
              </span>
            ) : usable.length === 0 ? (
              <span id={control.id} className="text-muted-foreground text-xs">
                {accounts.isPending ? t('accountsLoading') : t(retry ? 'noAccount' : 'noAccountManual', { channel: channelName(lead.item.channel) })}
              </span>
            ) : (
              <OptionSelect
                id={control.id}
                aria-describedby={control['aria-describedby']}
                value={selected?.id ?? ''}
                onValueChange={setAccountId}
                disabled={!mayAct}
                options={usable.map((a) => ({ value: a.id, label: accountLabel(a, t(`via.${a.via}`)) }))}
              />
            )
          }
        </FormField>
      ) : null}
      {retry ? (
        <Alert variant="warning" role="status">
          <InfoIcon aria-hidden />
          <AlertDescription>{t('retry')}</AlertDescription>
        </Alert>
      ) : null}
      {failure ? (
        <div className="whitespace-pre-line">
          <FormAlert details={errorDetailsOf(failure)}>{errorText(failure)}</FormAlert>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {canEdit && !retry ? (
          <Button
            type="button"
            variant="outline"
            disabled={!mayAct || !(editor.dirty || lead.draft?.needsReview) || trimmed === '' || tooLong}
            loading={save.isPending}
            onClick={() => save.mutate({ version: editor.baseVersion, text: editor.text })}
          >
            {save.isPending ? t('saving') : t(lead.draft?.needsReview && !editor.dirty ? 'keepReviewed' : 'save')}
          </Button>
        ) : null}
        {canApprove && manualFirst && !retry ? (
          <>
            <Button type="button" variant={copied ? 'outline' : 'default'} disabled={trimmed === '' || tooLong} onClick={copyDraft}>
              <CopyIcon data-icon="inline-start" aria-hidden />
              {t('manual.copy')}
            </Button>
            {postUrl ? (
              <a href={postUrl} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'outline' })}>
                <ExternalLinkIcon data-icon="inline-start" aria-hidden />
                {t('manual.open')}
              </a>
            ) : null}
            <Button
              type="button"
              variant={copied ? 'default' : 'outline'}
              disabled={!mayMarkPosted}
              loading={marking}
              title={POSTABLE_BY_HAND_STATUSES.has(lead.status) ? undefined : t('saveFirst')}
              onClick={markPosted}
            >
              <SquareCheckIcon data-icon="inline-start" aria-hidden />
              {marking ? t('manual.marking') : t('manual.mark')}
            </Button>
          </>
        ) : null}
        {canApprove ? (
          <>
            {manualFirst && !retry ? null : (
              <Button
                type="button"
                disabled={!mayAct || draft.replaced || !APPROVABLE_STATUSES.has(lead.status) || !selected || trimmed === '' || tooLong}
                loading={approving}
                title={APPROVABLE_STATUSES.has(lead.status) ? undefined : t('saveFirst')}
                onClick={() =>
                  selected &&
                  decide.mutate({
                    action: 'approve',
                    version: editor.baseVersion,
                    accountId: selected.id,
                    ...(canEdit && !retry && editor.dirty ? { text: editor.text } : {}),
                  })
                }
              >
                {approving ? t('approving') : t(retry ? 'approveAgain' : 'approve')}
              </Button>
            )}
            {!manualFirst && !retry ? (
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button type="button" variant="outline" loading={marking} />}>
                  {marking ? t('manual.marking') : t('manual.menu')}
                  <ChevronDownIcon data-icon="inline-end" aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="min-w-48">
                  <DropdownMenuGroup>
                    <DropdownMenuItem disabled={trimmed === '' || tooLong} onClick={copyDraft}>
                      <CopyIcon aria-hidden />
                      {t('manual.copy')}
                    </DropdownMenuItem>
                    {postUrl ? (
                      <DropdownMenuItem render={<a href={postUrl} target="_blank" rel="noopener noreferrer" />}>
                        <ExternalLinkIcon aria-hidden />
                        {t('manual.open')}
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem disabled={!mayMarkPosted} onClick={markPosted}>
                      <SquareCheckIcon aria-hidden />
                      {t('manual.mark')}
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            {!retry ? (
              <Button type="button" variant="outline" disabled={!mayAct} onClick={() => {
                  // The dialog shows this mutation's error: not one left from an approval.
                  decide.reset();
                  setSkipOpen(true);
                }}>
                {t('skip')}
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
      <ConfirmDialog
        open={skipOpen}
        onOpenChange={(next) => (next ? setSkipOpen(true) : closeSkip())}
        title={t('skipDialog.title')}
        description={t('skipDialog.description')}
        confirmLabel={t('skipDialog.confirm')}
        pending={decide.isPending}
        error={decide.error && !isHubError(decide.error, 'CONFLICT') ? errorText(decide.error) : null}
        errorDetails={errorDetailsOf(decide.error)}
        onConfirm={confirmSkip}
      >
        <div className="flex flex-col gap-1.5">
          <Label>
            <Checkbox checked={notALead} onCheckedChange={(on) => setNotALead(on)} />
            {t('skipDialog.notALead')}
          </Label>
          <p className="text-muted-foreground text-xs">{t('skipDialog.notALeadHint')}</p>
        </div>
        {notALead && canConfigure ? (
          <div className="flex min-w-0 flex-col gap-3">
            <figure className="flex flex-col gap-1">
              <figcaption className="text-muted-foreground text-xs">{t('skipDialog.excerpt')}</figcaption>
              <blockquote className="bg-surface-raised line-clamp-4 rounded-lg border px-3 py-2 text-sm leading-relaxed break-words whitespace-pre-line">
                {excerptOf(lead.item.text)}
              </blockquote>
            </figure>
            <FormField label={t('skipDialog.excludeKeywords')} description={t('skipDialog.excludeKeywordsHint')}>
              {(control) => (
                <TagInput
                  control={control}
                  values={excludeWords}
                  onChange={setExcludeWords}
                  labels={{
                    list: t('skipDialog.excludeKeywords'),
                    add: t('skipDialog.excludeAdd'),
                    addButton: t('skipDialog.excludeAddButton'),
                    remove: (value: string) => t('skipDialog.excludeRemove', { value }),
                    none: t('skipDialog.excludeNone'),
                    tooFewWords: tForms('excludeTooFewWords', { count: EXCLUDE_KEYWORD_MIN_WORDS }),
                  }}
                  max={EXCLUDE_KEYWORDS_MAX}
                  maxLength={60}
                  minLength={2}
                  minWords={EXCLUDE_KEYWORD_MIN_WORDS}
                  separators={/[\n,]/}
                />
              )}
            </FormField>
          </div>
        ) : null}
        <FormField label={t('skipDialog.reason')}>
          {(control) => <Input {...control} value={reason} maxLength={SKIP_REASON_MAX_LENGTH} onChange={(e) => setReason(e.target.value)} />}
        </FormField>
      </ConfirmDialog>
    </div>
  );
}

/** The start of a post, cut at a word near `EXCERPT_MAX_LENGTH`. */
function excerptOf(text: string): string {
  const flat = text.trim();
  if (flat.length <= EXCERPT_MAX_LENGTH) return flat;
  const cut = flat.slice(0, EXCERPT_MAX_LENGTH);
  const space = cut.lastIndexOf(' ');
  return `${(space > EXCERPT_MAX_LENGTH / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
