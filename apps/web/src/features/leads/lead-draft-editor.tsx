'use client';

import type { Lead, LeadDraft } from '@gomfeed/contracts';
import { useFormatter, useTranslations } from 'next-intl';
import { useCallback, useEffect, useState } from 'react';

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { StatusBadge } from '@/components/app/status-badge';
import { Button } from '@/components/ui/button';
import { useNow } from '@/data/data-source-context';
import { formatDateTime, formatRelative } from '@/lib/format';

import type { WorkspaceMembers } from './lead-members';
import { clearLocalDraft, type LocalDraftKey, readLocalDraft, writeLocalDraft } from './local-draft';

export interface EditorState {
  text: string;
  /** The lead version the text was written against; sent back on save and decide. */
  baseVersion: number;
  /** The text differs from the saved draft, or was written against an older version. */
  dirty: boolean;
  /** The text came back from this browser's storage. */
  restored: boolean;
  /**
   * The saved draft the text was written over; null when unknown (restored from storage). A newer
   * version with this same draft (a claim, a rule) moves the base on without asking.
   */
  baseText: string | null;
}

const savedState = (lead: Lead): EditorState => {
  const text = lead.draft?.text ?? '';
  return { text, baseVersion: lead.version, dirty: false, restored: false, baseText: text };
};

export interface DraftEditor {
  editor: EditorState;
  /** The text was written against a version the lead has moved past. */
  stale: boolean;
  /** Text the member set aside to load the latest draft, shown read-only until dropped. */
  aside: string | null;
  /** An assistant replaced the text while it was on screen, and the member has not said they read it. */
  replaced: boolean;
  confirmRead: () => void;
  type: (text: string) => void;
  /** Keep my text and save it over the new version. */
  keepMine: () => void;
  /** Load the latest draft and set my text aside to copy from. */
  loadLatest: () => void;
  /** Drop my text for the latest draft. */
  discardMine: () => void;
  dropAside: () => void;
  /** The hub accepted a save or a decision: start again from the lead it returned. */
  reset: (lead: Lead) => void;
}

/**
 * The text of a lead's draft as the member edits it. Unsaved text is kept in this browser per
 * user, workspace and lead; it is read after mount, so the first render matches the server's. With
 * nothing typed the editor follows the lead as it changes; typed text is never overwritten. Text an
 * assistant swapped in that way is flagged, so nobody approves words they have not seen.
 */
export function useDraftEditor(lead: Lead, storageKey: LocalDraftKey | null, editable: boolean, closed: boolean): DraftEditor {
  const savedText = lead.draft?.text ?? '';
  const [editor, setEditor] = useState(() => savedState(lead));
  const [aside, setAside] = useState<string | null>(null);
  const [replaced, setReplaced] = useState(false);
  const { userId, ws, leadId } = storageKey ?? { userId: '', ws: '', leadId: '' };

  useEffect(() => {
    if (!userId) return;
    const key = { userId, ws, leadId };
    // A lead decided elsewhere can never take the text again: drop what this browser kept of it.
    if (closed) clearLocalDraft(key);
    if (!editable) return;
    const local = readLocalDraft(key);
    if (local && local.text !== savedText) setEditor({ text: local.text, baseVersion: local.version, dirty: true, restored: true, baseText: null });
    else if (local) clearLocalDraft(key);
    // Only the text left from an earlier visit is restored; later changes come from typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editable, closed, userId, ws, leadId]);

  if (editor.baseVersion !== lead.version) {
    if (!editor.dirty) {
      if (lead.draft?.needsReview && editor.baseText !== savedText) setReplaced(true);
      setEditor(savedState(lead));
    } else if (editor.baseText === savedText) setEditor({ ...editor, baseVersion: lead.version });
  }

  const store = useCallback(
    (text: string, version: number, dirty: boolean) => {
      if (!storageKey) return;
      if (dirty) writeLocalDraft(storageKey, { text, version });
      else clearLocalDraft(storageKey);
    },
    [storageKey],
  );

  return {
    editor,
    stale: editor.dirty && editor.baseVersion !== lead.version,
    aside,
    replaced,
    confirmRead: () => setReplaced(false),
    type: (text) => {
      setReplaced(false);
      const dirty = editor.baseVersion !== lead.version || text !== savedText;
      setEditor({ ...editor, text, dirty, restored: false });
      store(text, editor.baseVersion, dirty);
    },
    keepMine: () => {
      const dirty = editor.text !== savedText;
      setEditor({ ...editor, baseVersion: lead.version, dirty, restored: false, baseText: savedText });
      store(editor.text, lead.version, dirty);
    },
    loadLatest: () => {
      setAside(editor.text);
      setEditor(savedState(lead));
      store('', lead.version, false);
    },
    discardMine: () => {
      setAside(null);
      setEditor(savedState(lead));
      store('', lead.version, false);
    },
    dropAside: () => setAside(null),
    reset: (updated) => {
      setReplaced(false);
      // Based on the lead still on screen, so the text does not fall back to it for the render
      // before the cache hands over `updated`; that version then resets it to the same text.
      const text = updated.draft?.text ?? '';
      setEditor({ text, baseVersion: lead.version, dirty: false, restored: false, baseText: text });
      store('', updated.version, false);
    },
  };
}

export interface DraftConflictDialogProps {
  open: boolean;
  /** A save or decision of this tab was refused, rather than the lead changing on its own. */
  refused: boolean;
  onKeepMine: () => void;
  onLoadLatest: () => void;
  onDiscard: () => void;
}

/** The lead moved on under unsaved text: the member picks what happens to it, nothing is lost silently. */
export function DraftConflictDialog({ open, refused, onKeepMine, onLoadLatest, onDiscard }: DraftConflictDialogProps) {
  const t = useTranslations('leads.decision.conflict');
  return (
    // Only one of the three choices closes it: Escape or a click outside leaves the text as it is.
    <AlertDialog open={open}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('title')}</AlertDialogTitle>
          <AlertDialogDescription>{t(refused ? 'refused' : 'moved')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="ghost" onClick={onDiscard}>
            {t('discard')}
          </Button>
          <Button variant="outline" onClick={onLoadLatest}>
            {t('loadLatest')}
          </Button>
          <Button onClick={onKeepMine}>{t('keepMine')}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Who wrote the draft, the AI or a member, who edited it last, and whether an assistant's text still waits for a person. The model and prompt stay out of a seller's view. */
export function DraftMeta({ draft, members }: { draft: LeadDraft; members: WorkspaceMembers }) {
  const t = useTranslations('leads.decision.meta');
  const format = useFormatter();
  const now = useNow();
  const editor = draft.editedBy ? (members.nameOf(draft.editedBy) ?? t(members.loaded ? 'formerMember' : 'aMember')) : null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {draft.needsReview ? <StatusBadge tone="warn">{t('needsReview')}</StatusBadge> : null}
      <p className="text-muted-foreground text-xs">
      {draft.model ? t('byAi') : t('byMember')}
      {' · '}
      <time dateTime={draft.draftedAt} title={formatDateTime(format, draft.draftedAt)}>
        {formatRelative(format, draft.draftedAt, now)}
      </time>
      {editor && draft.editedAt ? (
        <>
          {' · '}
          {t('editedBy', { name: editor })}{' '}
          <time dateTime={draft.editedAt} title={formatDateTime(format, draft.editedAt)}>
            {formatRelative(format, draft.editedAt, now)}
          </time>
        </>
      ) : null}
      </p>
    </div>
  );
}
