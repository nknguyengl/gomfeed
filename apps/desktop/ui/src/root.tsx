import { ExternalLinkIcon, LaptopIcon, ServerIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { asUiError, type Bridge, type LangPref, type Role, type UiError, type WindowState } from './lib/bridge';
import { AppVersionContext, toastError } from './lib/error-report';
import { guessLang, STRINGS, StringsContext } from './lib/i18n';
import { ServerView } from './server';
import { ErrorPanel, Frame } from './steps';
import { MemberView } from './member';

/** The window: the role question on a new computer, then the member's steps and settings or the server's state. */
export function Root({ bridge }: { bridge: Bridge }) {
  const [state, setState] = useState<WindowState | null>(null);

  useEffect(() => {
    let live = true;
    bridge
      .appState()
      .then((next) => live && setState(next))
      // Without an answer the wizard opens: it reads the computer itself and shows its own errors.
      .catch(() => live && setState({ lang: guessLang(navigator.language), language: 'system', appVersion: '', screen: 'member' }));
    return () => {
      live = false;
    };
  }, [bridge]);

  // The language changed in the other window (the server's computer has one for its own agent).
  useEffect(() => {
    let live = true;
    const off = bridge.onLanguageChanged(() => {
      void bridge.appState().then((next) => live && setState(next), () => {});
    });
    return () => {
      live = false;
      void off.then((stop) => stop());
    };
  }, [bridge]);

  // The page's language follows the app's, for screen readers and the browser's own words.
  useEffect(() => {
    if (state) document.documentElement.lang = state.lang;
  }, [state?.lang]);

  /** Keeps the chosen language; the window shows it once the app has. A failure leaves the words as they were. */
  const changeLanguage = async (language: LangPref) => {
    try {
      setState(await bridge.setLanguage(language));
    } catch (err) {
      if (state) toastError(STRINGS[state.lang], err, state.appVersion);
    }
  };

  if (!state) {
    const s = STRINGS[guessLang(navigator.language)];
    return <Frame headline={s.app.working} subline={s.app.subtitle} loading version={null} />;
  }
  switch (state.screen) {
    // The member's window, and the server's computer's window for its own agent: the same view.
    case 'member':
    case 'agent':
      return (
        <MemberView bridge={bridge} lang={state.lang} language={state.language} onLanguage={changeLanguage} version={state.appVersion} />
      );
    case 'server':
      return (
        <ServerView
          bridge={bridge}
          lang={state.lang}
          language={state.language}
          onLanguage={changeLanguage}
          version={state.appVersion}
          onDeleted={() => setState({ ...state, screen: 'chooseRole' })}
        />
      );
    case 'chooseRole':
      return <RoleChoice bridge={bridge} state={state} onChosen={(role) => setState({ ...state, screen: role })} />;
  }
}

/** Two answers to "what is this computer for?", each a line of what it means and its button. */
function RoleChoice({ bridge, state, onChosen }: { bridge: Bridge; state: WindowState; onChosen: (role: Role) => void }) {
  const s = STRINGS[state.lang];
  const [busy, setBusy] = useState<Role | null>(null);
  const [error, setError] = useState<UiError | null>(null);

  const choose = async (role: Role) => {
    setBusy(role);
    setError(null);
    try {
      await bridge.chooseRole(role);
      onChosen(role);
    } catch (err) {
      setError(asUiError(err));
      setBusy(null);
    }
  };

  const options = [
    { role: 'server' as const, Icon: ServerIcon, title: s.role.serverTitle, body: s.role.serverBody, button: s.role.serverButton },
    { role: 'member' as const, Icon: LaptopIcon, title: s.role.memberTitle, body: s.role.memberBody, button: s.role.memberButton },
  ];

  return (
    <StringsContext.Provider value={s}>
      <AppVersionContext.Provider value={state.appVersion}>
      <Frame headline={s.role.title} subline={s.role.body} loading={false} version={state.appVersion}>
        <div className="mt-4 flex flex-col gap-4">
          <ul aria-label={s.role.title} className="overflow-hidden rounded-xl bg-card ring-1 ring-border ring-inset [&>li+li]:border-t [&>li+li]:border-subtle">
            {options.map(({ role, Icon, title, body, button }) => (
              <li key={role} className="flex items-center gap-4 px-4 py-3.5">
                <Icon className="size-5 flex-none text-muted-foreground" aria-hidden />
                <div className="min-w-0 flex-1">
                  <h2 className="text-h2 font-semibold tracking-tight">{title}</h2>
                  <p className="mt-0.5 text-sm text-muted-foreground">{body}</p>
                </div>
                <Button variant={role === 'server' ? 'default' : 'outline'} disabled={busy !== null} onClick={() => void choose(role)}>
                  {busy === role && <Spinner aria-hidden />}
                  {button}
                </Button>
              </li>
            ))}
          </ul>
          {error && (
            <ErrorPanel
              error={error}
              disabled={busy !== null}
              onAction={(action) => action === 'retry' && void choose('server')}
            />
          )}
          {/* Said before anything else is done; the switch is in the Status tab of either role. */}
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
            {s.usage.notice}
            <Button variant="ghost" size="sm" onClick={() => void bridge.openLink({ guide: 'usageStats' })}>
              <ExternalLinkIcon data-icon="inline-start" aria-hidden />
              {s.usage.noticeLink}
            </Button>
          </p>
        </div>
      </Frame>
      </AppVersionContext.Provider>
    </StringsContext.Provider>
  );
}
