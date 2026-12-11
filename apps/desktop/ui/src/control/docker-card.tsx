import { CheckIcon, ChevronDownIcon, CopyIcon, PackageIcon } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';
import { asUiError, type Bridge, type DockerChoice, type DockerPart, type Restored, type UiError } from '../lib/bridge';
import { errorText, fill, useStrings } from '../lib/i18n';
import { RestoreDialog } from './restore-dialog';

/** The export to run beside a Docker install's `compose.yaml`: its database service, user and database. */
export const DOCKER_EXPORT = 'docker compose exec -T postgres pg_dump -Fc --username=postgres hub > gomfeed.dump';

const CARD = 'rounded-xl bg-card ring-1 ring-border ring-inset';

/**
 * Moving the data of a Docker install in: the command that exports it, its dump and `.env` (and the key
 * file the `.env` names) chosen by name, then a restore that keeps the old encryption key. The window
 * never sees a key: only which settings the `.env` gives. Few people ever need it, so it starts folded,
 * unless files were already chosen for it.
 */
export function DockerCard(props: {
  bridge: Bridge;
  /** Other work runs: nothing starts. */
  working: boolean;
  /** Runs the move the way the tab runs a restore. */
  onImport: (start: () => Promise<Restored>) => void;
}) {
  const { bridge } = props;
  const s = useStrings();
  const b = s.server.backup;
  const id = useId();
  const [choice, setChoice] = useState<DockerChoice | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [picking, setPicking] = useState(false);
  const [asking, setAsking] = useState(false);
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    bridge.dockerChoice().then(
      (read) => {
        setChoice(read);
        if (read.dump || read.env) setOpen(true);
      },
      (err: unknown) => setError(asUiError(err)),
    );
  }, [bridge]);

  const choose = async (part: DockerPart) => {
    setPicking(true);
    setError(null);
    try {
      setChoice(await bridge.chooseDockerFile(part));
    } catch (err) {
      setError(asUiError(err));
    }
    setPicking(false);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(DOCKER_EXPORT);
      setCopied(true);
    } catch (err) {
      setError(asUiError(err));
    }
  };

  const problem = error ?? choice?.problem ?? null;
  const fileRow = (part: DockerPart, label: string, name: string | null | undefined) => (
    <div className="flex min-h-9 items-center gap-3">
      <span id={`${id}-${part}`} className="w-36 shrink-0 text-sm font-medium">
        {label}
      </span>
      <span className="selectable min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{name ?? b.notChosen}</span>
      <Button
        variant="outline"
        size="sm"
        aria-describedby={`${id}-${part}`}
        disabled={props.working || picking}
        onClick={() => void choose(part)}
      >
        {name ? b.change : b.choose}
      </Button>
    </div>
  );

  return (
    <Collapsible open={open} onOpenChange={setOpen} render={<section aria-labelledby={`${id}-title`} />} className={`${CARD} flex flex-col`}>
      <div className="flex items-start gap-3 px-4 pt-3.5 pb-3">
        <PackageIcon className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1">
          <h2 id={`${id}-title`} className="text-h2 font-semibold tracking-tight">
            {b.dockerTitle}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{b.dockerBody}</p>
        </div>
        <CollapsibleTrigger render={<Button variant="ghost" size="sm" />}>
          <ChevronDownIcon className={cn('transition-transform duration-200 ease-(--ease)', open && 'rotate-180')} aria-hidden />
          {open ? b.dockerHide : b.dockerShow}
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <ol className="flex list-decimal flex-col gap-3 border-t border-subtle py-3.5 pr-4 pl-9 text-sm marker:text-muted-foreground">
          <li>
            <div className="flex flex-col gap-1.5">
              <span>{b.dockerStep1}</span>
              <span className="flex items-start gap-2">
                <code className="selectable min-w-0 flex-1 rounded-md bg-muted px-2 py-1.5 font-mono text-xs break-all">{DOCKER_EXPORT}</code>
                <Button variant="ghost" size="icon-sm" aria-label={copied ? b.copied : b.copyCommand} onClick={() => void copy()}>
                  {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                </Button>
              </span>
            </div>
          </li>
          <li>
            <div className="flex flex-col gap-1.5">
              <span>{b.dockerStep2}</span>
              <div className="flex flex-col">
                {fileRow('dump', b.dockerDump, choice?.dump)}
                {fileRow('env', b.dockerEnv, choice?.env)}
                {choice?.keyFileNamed && fileRow('keyFile', b.dockerKey, choice.keyFile)}
              </div>
              {choice?.keyFileNamed && !choice.keyFile && (
                <p className="text-muted-foreground">{fill(b.dockerKeyNeeded, { file: choice.keyFileNamed })}</p>
              )}
              {problem && (
                <p role="alert" className="text-err">
                  {errorText(s, problem.key)}
                </p>
              )}
              {choice && choice.settings.length > 0 && (
                <p className="text-muted-foreground">
                  {b.dockerSettings} <span className="font-mono text-xs">{choice.settings.join(', ')}</span>
                </p>
              )}
            </div>
          </li>
          <li>{b.dockerStep3}</li>
        </ol>
        <div className="flex justify-end border-t border-subtle px-4 py-3">
          <Button disabled={props.working || picking || !choice?.ready} onClick={() => setAsking(true)}>
            {b.dockerStart}
          </Button>
        </div>
      </CollapsibleContent>
      <RestoreDialog
        open={asking}
        onOpenChange={setAsking}
        what={b.dockerWhat}
        encrypted={false}
        onConfirm={() =>
          props.onImport(async () => {
            const restored = await bridge.importDocker();
            setChoice(await bridge.dockerChoice());
            return restored;
          })
        }
      />
    </Collapsible>
  );
}
