'use client';

import { type IndustrySuggestion, type LeadSettings, SITE_READ_PROBLEMS, type SiteReadProblem } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRightIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { ErrorAlert, FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { QueryState } from '@/components/app/query-state';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { useHubFetcher } from '@/data/data-source-context';
import { errorCodeOf } from '@/data/hub/errors';
import { suggestIndustry, suggestIndustryForMe } from '@/data/hub/industries';
import { leadSettingsQuery, meQuery, wsKey } from '@/data/queries';
import { CreateWorkspaceForm } from '@/features/identity/create-workspace-form';
import { workspaceAuth } from '@/lib/auth-client';
import { errorDetailsOf, useDescribeError } from '@/lib/describe-error';

import { type BusinessInputValue, BusinessInput, type SuggestRequest } from './business-input';
import { ConfirmProfile } from './confirm-profile';
import {
  clearOnboardingDraft,
  NEW_WORKSPACE_DRAFT,
  type NewWorkspace,
  type OnboardingView,
  readOnboardingDraft,
  type ResultDraft,
  writeOnboardingDraft,
} from './onboarding-draft-storage';
import { NewWorkspaceFrame, OnboardingFrame, type OnboardingFrameProps } from './onboarding-frame';
import { KeywordsStep } from './keywords-step';
import { NO_PROGRESS, type OnboardingDraft, saveOnboarding, SaveOnboardingError, type SaveProgress, type SaveStep, type SaveTarget } from './save-onboarding';
import { SetupActions } from './setup-shell';
import { NO_SUGGEST_PROGRESS, SuggestProgress, type SuggestProgressState, withStep } from './suggest-progress';

const isProblem = (code: string | undefined): code is SiteReadProblem => (SITE_READ_PROBLEMS as readonly string[]).includes(code ?? '');

/** A fanpage link: its read problems get their own wording. */
const isFacebookLink = (url: string) => /(^|\/\/|\.)(facebook\.com|fb\.com)(\/|$)/i.test(url.trim());

/** The run screen's link for the sources the workspace was assigned. */
export const runHref = (ws: string, sourceIds: readonly string[]) =>
  sourceIds.length > 0 ? `/w/${ws}/onboarding/run?sources=${sourceIds.map(encodeURIComponent).join(',')}` : `/w/${ws}/onboarding/run`;

/**
 * The result to edit. The words come from the member's own answers when the research drew some
 * from them, else from the industry's defaults.
 */
const draftOf = (suggestion: IndustrySuggestion): ResultDraft => {
  const profile = (suggestion.match ?? suggestion.proposal)!;
  return {
    suggestion,
    company: suggestion.company,
    keywords: [...(suggestion.keywords.length > 0 ? suggestion.keywords : profile.defaultKeywords)],
    excludeKeywords: [...(suggestion.excludeKeywords.length > 0 ? suggestion.excludeKeywords : profile.defaultExcludeKeywords)],
  };
};

/** The onboarding of a workspace: what it sells, the research, the profile and the keywords, then the first run. */
export function OnboardingScreen({ ws }: { ws: string }) {
  const t = useTranslations('onboarding');
  const fetcher = useHubFetcher();
  const me = useQuery(meQuery(fetcher));
  const settings = useQuery(leadSettingsQuery(fetcher, ws));
  if (me.data && settings.data) return <OnboardingFlow target={{ kind: 'workspace', ws, settings: settings.data }} userId={me.data.user.id} siteReading={me.data.siteReading} />;
  return (
    <OnboardingFrame view="what" heading={t('views.what.title')} lead={t('views.what.lead')}>
      <QueryState query={me} errorTitle={t('loadFailed')}>
        {() => (
          <QueryState query={settings} errorTitle={t('loadFailed')}>
            {() => null}
          </QueryState>
        )}
      </QueryState>
    </OnboardingFrame>
  );
}

/**
 * The wizard of a new workspace: its name first, then the same steps as a workspace's onboarding.
 * Nothing is created until the save, which creates the workspace first; `exit` is the page's way
 * out (back to the list, or sign out).
 */
export function NewWorkspaceOnboarding({ exit }: { exit: ReactNode }) {
  const t = useTranslations('auth.workspaces');
  const to = useTranslations('onboarding');
  const fetcher = useHubFetcher();
  const me = useQuery(meQuery(fetcher));
  if (me.data) {
    return <OnboardingFlow target={{ kind: 'new', exit, workspaceIds: me.data.workspaces.map((w) => w.id) }} userId={me.data.user.id} siteReading={me.data.siteReading} />;
  }
  return (
    <NewWorkspaceFrame view="name" heading={t('setupHeading')} lead={t('setupLead')} name={null} exit={exit}>
      <QueryState query={me} errorTitle={to('loadFailed')}>
        {() => null}
      </QueryState>
    </NewWorkspaceFrame>
  );
}

/** Where the wizard runs: in a workspace, with its settings; or before one, which the save creates. */
type FlowTarget =
  | { kind: 'workspace'; ws: string; settings: LeadSettings }
  | { kind: 'new'; exit: ReactNode; /** The user's workspaces, to tell whether one a save created still exists. */ workspaceIds: readonly string[] };

/** The frame of the wizard's target: a workspace's, or the new workspace's with its name so far. */
function FlowFrame({ target, name, ...props }: OnboardingFrameProps & { target: FlowTarget; name: string | null }) {
  return target.kind === 'workspace' ? <OnboardingFrame {...props} /> : <NewWorkspaceFrame {...props} name={name} exit={target.exit} />;
}

const createWorkspace = async ({ name, timezone }: NewWorkspace) => (await workspaceAuth.create(name, timezone)).id;

function OnboardingFlow({ target, userId, siteReading }: { target: FlowTarget; userId: string; siteReading: boolean }) {
  const t = useTranslations('onboarding');
  const tw = useTranslations('auth.workspaces');
  const tp = useTranslations('onboarding.problems');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const router = useRouter();
  const describe = useDescribeError();
  const ws = target.kind === 'workspace' ? target.ws : null;
  const draftKey = { userId, ws: ws ?? NEW_WORKSPACE_DRAFT };
  const fallbackRef = useRef<HTMLTextAreaElement>(null);
  // The wizard as it was left in this tab, read once: from then on the page is the source of truth.
  const [restored] = useState(() => readOnboardingDraft(draftKey));
  const [workspace, setWorkspace] = useState<NewWorkspace | null>(restored?.workspace ?? null);
  // A new workspace is named first; a workspace's onboarding has no such step.
  const [view, setView] = useState<OnboardingView>(() => {
    if (target.kind === 'new' && !restored?.workspace) return 'name';
    const reopened = restored?.view ?? 'what';
    return target.kind === 'workspace' && reopened === 'name' ? 'what' : reopened;
  });
  const [input, setInput] = useState<BusinessInputValue>(
    restored?.input ?? { text: siteReading && target.kind === 'workspace' ? (target.settings.siteUrl ?? '') : '', extra: '', buyerWords: '', notBuyers: '' },
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [fallback, setFallback] = useState('');
  const [fallbackError, setFallbackError] = useState<string>();
  const [draft, setDraft] = useState<ResultDraft | null>(restored?.draft ?? null);
  const [editing, setEditing] = useState(false);
  // A workspace a save created before a reload is not created again, while it still exists: one
  // deleted since is made anew rather than failing every retry.
  const [progress, setProgress] = useState<SaveProgress>(() => {
    const created = restored?.workspaceId ?? null;
    return { ...NO_PROGRESS, workspaceId: target.kind === 'new' && created !== null && target.workspaceIds.includes(created) ? created : null };
  });
  const [failedStep, setFailedStep] = useState<SaveStep | null>(null);
  const [research, setResearch] = useState<SuggestProgressState>(NO_SUGGEST_PROGRESS);

  const problemText = (code: SiteReadProblem, url: string) => (isFacebookLink(url) && code !== 'READER_UNAVAILABLE' ? tp('FANPAGE') : tp(code));

  const suggest = useMutation({
    mutationFn: (request: SuggestRequest) => {
      const onStep = (step: Parameters<typeof withStep>[1]) => setResearch((state) => withStep(state, step));
      return ws ? suggestIndustry(fetcher, ws, request, onStep) : suggestIndustryForMe(fetcher, request, onStep);
    },
    onMutate: () => {
      setProblem(null);
      setResearch(NO_SUGGEST_PROGRESS);
      setView('research');
    },
    onSuccess: (suggestion) => {
      setDraft(draftOf(suggestion));
      setEditing(false);
      setProgress(NO_PROGRESS);
      setFailedStep(null);
      setView('confirm');
    },
    onError: (error, request) => {
      const code = errorCodeOf(error);
      if (isProblem(code) && request.url) {
        // What was typed beside the link starts the description, so it is not asked for again.
        setFallback((typed) => typed || (request.description ?? ''));
        setProblem(problemText(code, request.url));
      } else setView('what');
    },
  });

  // A link that could not be read asks for words: the field takes the focus once it shows.
  useEffect(() => {
    if (problem) fallbackRef.current?.focus();
  }, [problem]);

  const draftWs = draftKey.ws;
  const createdWs = progress.workspaceId;
  // Set once the save ends: a render it left pending must not store the finished wizard again.
  const saved = useRef(false);
  useEffect(() => {
    if (!saved.current) writeOnboardingDraft({ userId, ws: draftWs }, { view, input, draft, workspace, workspaceId: createdWs });
  }, [userId, draftWs, view, input, draft, workspace, createdWs]);

  const saveTarget = (): SaveTarget => {
    if (target.kind === 'workspace') return { kind: 'workspace', ws: target.ws, current: target.settings };
    return {
      kind: 'new',
      workspace: workspace!,
      create: async (values) => {
        const id = await createWorkspace(values);
        // Kept in the draft at once: a reload before the save ends must not create a second one.
        setProgress((current) => ({ ...current, workspaceId: id }));
        return id;
      },
    };
  };

  const save = useMutation({
    mutationFn: (confirmed: OnboardingDraft) => saveOnboarding(fetcher, saveTarget(), confirmed, progress),
    onSuccess: async (result) => {
      // The profile and the sources are saved: a draft left behind would reopen a finished wizard.
      saved.current = true;
      clearOnboardingDraft({ userId, ws: draftWs });
      // A new workspace is in the account's list from now on.
      await qc.invalidateQueries({ queryKey: target.kind === 'new' ? ['me'] : wsKey(result.ws) });
      router.push(runHref(result.ws, result.sourceIds));
    },
    onError: (error) => {
      if (error instanceof SaveOnboardingError) {
        setProgress(error.progress);
        setFailedStep(error.step);
      }
    },
  });

  const start = () => {
    if (!draft) return;
    const { suggestion } = draft;
    save.mutate({
      industry: suggestion.match ? { kind: 'match', id: suggestion.match.id } : { kind: 'proposal', profile: suggestion.proposal! },
      keywords: draft.keywords,
      excludeKeywords: draft.excludeKeywords,
      company: draft.company,
      siteUrl: suggestion.read.kind === 'description' || suggestion.read.problem ? null : suggestion.read.url,
    });
  };

  const describeInstead = () => {
    const description = fallback.trim();
    if (description.length < 10) return setFallbackError(t('input.tooShort'));
    setFallbackError(undefined);
    // The answers about clients sent with the link go with the words too.
    const { buyerWords, notBuyers } = suggest.variables ?? {};
    suggest.mutate({ description, ...(buyerWords ? { buyerWords } : {}), ...(notBuyers ? { notBuyers } : {}) });
  };

  const readFailed = Boolean(suggest.error && isProblem(errorCodeOf(suggest.error)) && suggest.variables?.url);
  const suggestFailure = suggest.error && !readFailed ? suggest.error : null;
  const saveCause = save.error instanceof SaveOnboardingError ? save.error.cause : save.error;

  if (view === 'name' || (target.kind === 'new' && !workspace)) {
    return (
      <FlowFrame target={target} name={workspace?.name ?? null} view="name" heading={tw('setupHeading')} lead={tw('setupLead')}>
        <CreateWorkspaceForm
          value={workspace}
          onSubmit={(values) => {
            setWorkspace(values);
            setView('what');
          }}
        />
      </FlowFrame>
    );
  }

  if (view === 'research') {
    return (
      <FlowFrame target={target} name={workspace?.name ?? null} view="research" heading={t('views.research.title')} lead={t('views.research.lead')}>
        <SuggestProgress
          state={research}
          link={Boolean(suggest.variables?.url)}
          failed={problem !== null}
          fallback={
            problem ? (
              <Card className="border-warning/40 bg-warning/5 ring-1 ring-warning/30 gap-4 p-5" role="alert">
                <p className="text-body">
                  {problem} {tp('describeInstead')}
                </p>
                <FormField label={tp('fallbackLabel')} error={fallbackError}>
                  {(control) => (
                    <Textarea
                      {...control}
                      ref={fallbackRef}
                      rows={3}
                      maxLength={1000}
                      placeholder={tp('fallbackPlaceholder')}
                      value={fallback}
                      onChange={(e) => setFallback(e.target.value)}
                    />
                  )}
                </FormField>
                <div>
                  <Button type="button" onClick={describeInstead}>
                    {tp('fallbackSubmit')}
                  </Button>
                </div>
              </Card>
            ) : null
          }
        />
        {problem ? <SetupActions onBack={() => setView('what')} /> : null}
      </FlowFrame>
    );
  }

  if (view === 'confirm' && draft) {
    const { read } = draft.suggestion;
    const lead =
      read.kind === 'website'
        ? t('views.confirm.leadWebsite', { pages: read.pages })
        : read.kind === 'facebook_page'
          ? t('views.confirm.leadFanpage')
          : t('views.confirm.leadDescription');
    return (
      <FlowFrame target={target} name={workspace?.name ?? null} view="confirm" heading={t('views.confirm.title')} lead={lead}>
        <ConfirmProfile
          suggestion={draft.suggestion}
          company={draft.company}
          onChange={(company) => setDraft({ ...draft, company })}
          readProblem={read.problem ? problemText(read.problem, read.url ?? input.text) : null}
          onEditingChange={setEditing}
        />
        <SetupActions onBack={() => setView('what')}>
          <Button type="button" disabled={editing} onClick={() => setView('sources')}>
            {t('save.next')}
            <ArrowRightIcon data-icon="inline-end" aria-hidden />
          </Button>
        </SetupActions>
      </FlowFrame>
    );
  }

  if (view === 'sources' && draft) {
    return (
      <FlowFrame target={target} name={workspace?.name ?? null} view="sources" heading={t('views.sources.title')} lead={t('views.sources.lead')}>
        <KeywordsStep
          keywords={draft.keywords}
          onKeywords={(keywords) => setDraft({ ...draft, keywords })}
          excludeKeywords={draft.excludeKeywords}
          onExcludeKeywords={(excludeKeywords) => setDraft({ ...draft, excludeKeywords })}
          sources={draft.suggestion.sources}
          catalogKinds={draft.suggestion.catalogKinds}
        />
        {failedStep ? (
          <FormAlert details={errorDetailsOf(saveCause)}>
            {t(`save.failed.${failedStep}`)} {saveCause ? describe(saveCause) : null}
          </FormAlert>
        ) : null}
        <SetupActions onBack={() => setView('confirm')} backDisabled={save.isPending}>
          <Button type="button" loading={save.isPending} onClick={start}>
            {save.isPending ? t('save.saving') : failedStep ? t('save.retry') : t('save.submit')}
            {save.isPending ? null : <ArrowRightIcon data-icon="inline-end" aria-hidden />}
          </Button>
        </SetupActions>
      </FlowFrame>
    );
  }

  return (
    <FlowFrame target={target} name={workspace?.name ?? null} view="what" heading={t('views.what.title')} lead={t('views.what.lead')}>
      <BusinessInput
        siteReading={siteReading}
        value={input}
        onChange={setInput}
        onSubmit={(request) => suggest.mutate(request)}
        alert={suggestFailure ? <ErrorAlert error={suggestFailure} /> : null}
      />
    </FlowFrame>
  );
}
