import { ActivityIcon, AppWindowIcon, BuildingIcon, FolderOpenIcon, ListChecksIcon, RefreshCwIcon } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useAppUpdate } from './app-update';
import { ControlShell, PageHead } from './control/shell';
import type { NavGroup } from './control/sidebar';
import { asUiError, type Bridge, type Lang, type LangPref, type MemberState, type UiError, type UninstallResult } from './lib/bridge';
import { AppVersionContext, toastError } from './lib/error-report';
import { STRINGS, StringsContext, type Strings } from './lib/i18n';
import { AccountTab } from './member/account-tab';
import { ProfilesTab } from './member/profiles-tab';
import { StatusTab } from './member/status-tab';
import { TRAY_TONES } from './member/shared';
import { RemovedPage, UpdateTab } from './member/update-tab';
import { ErrorPanel, Frame, Pill } from './steps';
import { Wizard } from './wizard';

/** The settings read again this often while they show: a Chrome window logs in, the tray pauses. */
export const MEMBER_POLL_MS = 10_000;

export const MEMBER_TABS = ['status', 'profiles', 'account', 'update'] as const;
export type MemberTab = (typeof MEMBER_TABS)[number];

/**
 * The agent window's tabs: this computer's social reading, then on a member's computer its upkeep. On
 * the server's computer the app updates from the server's window and Gomfeed is never removed from here.
 */
export function memberGroups(s: Strings, server: boolean): NavGroup<MemberTab>[] {
  const nav = s.member.nav;
  const groups: NavGroup<MemberTab>[] = [
    {
      key: 'agent',
      label: s.member.navGroups.agent,
      tabs: [
        { id: 'status', name: nav.status, icon: ActivityIcon },
        { id: 'profiles', name: nav.profiles, icon: AppWindowIcon },
        { id: 'account', name: nav.account, icon: BuildingIcon },
      ],
    },
  ];
  if (!server) {
    groups.push({ key: 'maintenance', label: s.member.navGroups.maintenance, tabs: [{ id: 'update', name: nav.update, icon: RefreshCwIcon }] });
  }
  return groups;
}

/** `back`: the steps opened from the settings, and go back to them. */
type Mode = { at: 'loading' } | { at: 'steps'; back: boolean } | { at: 'controls' } | { at: 'removed'; result: UninstallResult };

/**
 * A member's window: the setup steps until Gomfeed runs here, then the settings of this computer with
 * the sidebar, from which the steps open again. After Gomfeed is removed, what is left to do.
 */
export function MemberView(props: { bridge: Bridge; lang: Lang; language: LangPref; onLanguage: (language: LangPref) => Promise<void>; version: string }) {
  const { bridge } = props;
  const [mode, setMode] = useState<Mode>({ at: 'loading' });

  useEffect(() => {
    let live = true;
    bridge
      .wizardState(true)
      // Set up as far as the last check: the settings. A login, an install or Chrome still missing: the steps.
      .then((st) => live && setMode(st.confirmWrites || (st.step !== 'finish' && st.step !== 'done') ? { at: 'steps', back: false } : { at: 'controls' }))
      .catch(() => live && setMode({ at: 'steps', back: false }));
    return () => {
      live = false;
    };
  }, [bridge]);

  // The tray asks "turn posting on?" in the steps' window: shown over the settings, it goes to the steps.
  useEffect(() => {
    if (mode.at !== 'controls') return;
    const sub = bridge.onShown(() => {
      void bridge
        .wizardState(true)
        .then((st) => st.confirmWrites && setMode({ at: 'steps', back: true }))
        .catch(() => {});
    });
    return () => void sub.then((off) => off());
  }, [bridge, mode.at]);

  const sidebar = mode.at === 'controls';
  useEffect(() => {
    if (mode.at === 'loading') return;
    void bridge.fitMemberWindow(sidebar).catch(() => {});
  }, [bridge, mode.at, sidebar]);

  const s = STRINGS[props.lang];
  switch (mode.at) {
    case 'loading':
      return <Frame headline={s.app.working} subline={s.app.subtitle} loading version={props.version || null} />;
    case 'steps':
      return (
        <Wizard
          bridge={bridge}
          overlay={false}
          onBack={mode.back ? () => setMode({ at: 'controls' }) : undefined}
          onDone={() => setMode({ at: 'controls' })}
        />
      );
    case 'removed':
      return (
        <StringsContext.Provider value={s}>
          <AppVersionContext.Provider value={props.version}>
            <RemovedPage bridge={bridge} result={mode.result} version={props.version} />
          </AppVersionContext.Provider>
        </StringsContext.Provider>
      );
    case 'controls':
      return (
        <MemberControls
          {...props}
          s={s}
          onSetup={() => setMode({ at: 'steps', back: true })}
          onSignedOut={() => setMode({ at: 'steps', back: false })}
          onRemoved={(result) => setMode({ at: 'removed', result })}
        />
      );
  }
}

/** The settings of a set-up computer, with the sidebar. */
function MemberControls(props: {
  bridge: Bridge;
  s: Strings;
  lang: Lang;
  language: LangPref;
  onLanguage: (language: LangPref) => Promise<void>;
  version: string;
  onSetup: () => void;
  onSignedOut: () => void;
  onRemoved: (result: UninstallResult) => void;
}) {
  const { bridge, s } = props;
  const [tab, setTab] = useState<MemberTab>('status');
  const [state, setState] = useState<MemberState | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  // One read at a time: a slow Gomfeed must not pile reads up behind the poll. A read asked for meanwhile
  // (a change just made) runs once that one ends, so an answer from before the change never stays.
  const reading = useRef(false);
  const again = useRef(false);
  const appUpdate = useAppUpdate(bridge);

  const load = useCallback(async () => {
    if (reading.current) {
      again.current = true;
      return;
    }
    reading.current = true;
    try {
      do {
        again.current = false;
        try {
          setState(await bridge.memberState());
          setError(null);
        } catch (err) {
          setError(asUiError(err));
        }
      } while (again.current);
    } finally {
      reading.current = false;
    }
  }, [bridge]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, MEMBER_POLL_MS);
    const sub = bridge.onShown(() => void load());
    return () => {
      window.clearInterval(timer);
      void sub.then((off) => off());
    };
  }, [bridge, load]);

  // The tray installs a member's new app at once and shows this window: its progress is on the Updates tab.
  const installing = appUpdate.state?.task?.kind === 'downloading' || appUpdate.state?.task?.kind === 'installing';
  useEffect(() => {
    if (installing && state?.server === false) setTab('update');
  }, [installing, state?.server]);

  const version = state?.appVersion || props.version;
  const tray = state?.tray ?? 'unknown';
  // Until the first read says otherwise, as on the server's computer: no upkeep tab that may not stay.
  const server = state?.server ?? true;
  const groups = memberGroups(s, server);
  // A tab this computer does not have (the server's, once read) shows the status instead.
  const shown: MemberTab = groups.some((g) => g.tabs.some((t) => t.id === tab)) ? tab : 'status';
  const head = s.member.head[shown];
  const actions =
    shown === 'status' ? (
      <>
        <Button variant="outline" onClick={() => void bridge.openAgentLogs().catch((err: unknown) => toastError(s, err, version))}>
          <FolderOpenIcon data-icon="inline-start" aria-hidden />
          {s.server.logs}
        </Button>
        <Button variant="outline" onClick={props.onSetup}>
          <ListChecksIcon data-icon="inline-start" aria-hidden />
          {s.member.openSetup}
        </Button>
      </>
    ) : undefined;

  const reload = () => void load();
  const bodies: Record<MemberTab, (st: MemberState) => ReactNode> = {
    status: (st) => (
      <StatusTab
        bridge={bridge}
        state={st}
        lang={props.lang}
        pollMs={MEMBER_POLL_MS}
        onSetup={props.onSetup}
        onProfiles={() => setTab('profiles')}
        onChanged={reload}
      />
    ),
    profiles: (st) => <ProfilesTab bridge={bridge} state={st} onChanged={reload} />,
    account: (st) => <AccountTab bridge={bridge} state={st} onChanged={reload} onSignedOut={props.onSignedOut} onSetup={props.onSetup} />,
    update: () => <UpdateTab bridge={bridge} lang={props.lang} update={appUpdate} onChanged={reload} onRemoved={props.onRemoved} />,
  };

  return (
    <StringsContext.Provider value={s}>
      <AppVersionContext.Provider value={version}>
        <ControlShell
          groups={groups}
          tab={shown}
          onTab={setTab}
          status={<Pill tone={TRAY_TONES[tray]}>{s.tray[tray]}</Pill>}
          badges={!server && appUpdate.state?.available ? { update: { text: s.control.badge.new, tone: 'info' } } : {}}
          version={version}
          language={props.language}
          onLanguage={props.onLanguage}
          fact={state ? { label: s.member.foot.engine, value: state.engineVersion ?? s.member.foot.none } : null}
          head={<PageHead title={head.title} body={head.body} actions={actions} />}
        >
          {/* A first read that failed has nothing to show but its message. */}
          {!state && error && <ErrorPanel error={error} disabled={false} onAction={reload} />}
          {state && bodies[shown](state)}
        </ControlShell>
      </AppVersionContext.Provider>
    </StringsContext.Provider>
  );
}
