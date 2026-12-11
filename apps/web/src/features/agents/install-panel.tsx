'use client';

import { ChevronDownIcon, DownloadIcon, InfoIcon, TriangleAlertIcon } from 'lucide-react';
import Image from 'next/image';
import { useTranslations } from 'next-intl';
import { type ReactNode, type RefObject, useRef, useState } from 'react';
import { DESKTOP_OSES, type DesktopOs } from '@gomfeed/web-kit/desktop-download';

import { CopyButton } from '@/components/app/copy-button';
import { Panel, PanelHead, PanelSection, PanelTitle } from '@/components/app/panel';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';


const CHANNELS = ['macos', 'windows'] as const;
type Channel = (typeof CHANNELS)[number];

/**
 * The pictures of the screens a system stops the app at, in public/agents, drawn with the button to press
 * ringed. Width and height are the CSS size; the files are twice that.
 */
const SHOTS = {
  macNotOpened: { src: '/agents/mac-not-opened.png', width: 260, height: 230 },
  macOpenAnyway: { src: '/agents/mac-open-anyway.png', width: 404, height: 240 },
  windowsKeep: { src: '/agents/windows-keep.png', width: 404, height: 187 },
  windowsMoreInfo: { src: '/agents/windows-more-info.png', width: 388, height: 232 },
  windowsRunAnyway: { src: '/agents/windows-run-anyway.png', width: 388, height: 232 },
  windowsSmartAppControl: { src: '/agents/windows-smart-app-control.png', width: 372, height: 220 },
} as const;
type Shot = keyof typeof SHOTS;

interface OpenStep {
  /** The message key under agents.install.desktop holding the step's title and body. */
  key: `${DesktopOs}.steps.${1 | 2 | 3 | 4}`;
  shot?: Shot;
  /** A muted line under the body, as a message key under agents.install.desktop. */
  note?: 'mac.older';
  /** The SmartScreen step links down to the Smart App Control row. */
  sacLink?: boolean;
}

/** Each system's steps between the download and the app's own guide. */
const OPEN_STEPS = {
  mac: [
    { key: 'mac.steps.1' },
    { key: 'mac.steps.2', shot: 'macNotOpened' },
    { key: 'mac.steps.3', shot: 'macOpenAnyway', note: 'mac.older' },
    { key: 'mac.steps.4' },
  ],
  windows: [
    { key: 'windows.steps.1', shot: 'windowsKeep' },
    { key: 'windows.steps.2', shot: 'windowsMoreInfo', sacLink: true },
    { key: 'windows.steps.3', shot: 'windowsRunAnyway' },
    { key: 'windows.steps.4' },
  ],
} as const satisfies Record<DesktopOs, readonly OpenStep[]>;

/** The one-line install for each channel; the scripts are served by this origin (packaging/install). */
export function installCommand(channel: Channel, origin: string): string {
  switch (channel) {
    case 'macos':
      return `curl -fsSL ${origin}/install.sh | sh`;
    case 'windows':
      return `irm ${origin}/install.ps1 | iex`;
  }
}

/** Logs in through the browser to this origin, opens Chrome for the networks and starts the agent. */
export function setupCommand(origin: string): string {
  return `gomfeed setup --url ${origin}`;
}

/** Brings a folded row into view once it has opened, and puts focus on its trigger. */
function reveal(ref: RefObject<HTMLButtonElement | null>) {
  requestAnimationFrame(() => {
    const trigger = ref.current;
    if (!trigger) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    trigger.scrollIntoView?.({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    trigger.focus({ preventScroll: true });
  });
}

function CommandRow({ command, copyLabel, testId }: { command: string; copyLabel: string; testId: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className="bg-muted/40 min-w-0 flex-1 rounded-lg border p-3 font-mono text-xs break-all" data-testid={testId}>
        {command}
      </code>
      <CopyButton text={command} label={copyLabel} />
    </div>
  );
}

/** The step number in a ring, like the desktop app's checklist. */
function StepMark({ n }: { n: number }) {
  return (
    <span
      aria-hidden
      className="text-muted-foreground ring-border-hover grid size-6 shrink-0 place-items-center rounded-full text-xs font-medium tabular-nums ring-1 ring-inset"
    >
      {n}
    </span>
  );
}

function StepShot({ shot }: { shot: Shot }) {
  const t = useTranslations('agents.install.desktop.shots');
  const { src, width, height } = SHOTS[shot];
  return (
    <figure className="bg-muted/60 grid min-h-49 place-items-center overflow-hidden rounded-lg border px-2 py-3.5 sm:px-4 sm:py-5">
      <Image src={src} width={width} height={height} alt={t(`${shot}.alt`)} unoptimized className="h-auto max-w-full" />
    </figure>
  );
}

/** One row of the guide: its number, a short title naming what to click, a sentence, and a picture if any. */
function StepRow({ n, title, shot, children }: { n: number; title: string; shot?: Shot; children?: ReactNode }) {
  return (
    <li className="border-subtle grid grid-cols-[1.5rem_minmax(0,1fr)] items-start gap-x-3 gap-y-3 p-4 not-first:border-t @min-[46rem]:grid-cols-[1.5rem_minmax(0,1fr)_26rem]">
      <StepMark n={n} />
      <div className="flex max-w-136 flex-col items-start gap-1.5 text-sm @min-[46rem]:pr-3">
        <h3 className="text-body leading-6 font-medium text-balance">
          <span className="sr-only">{n}. </span>
          {title}
        </h3>
        {children}
      </div>
      {shot ? (
        <div className="col-start-2 @min-[46rem]:col-start-3">
          <StepShot shot={shot} />
        </div>
      ) : null}
    </li>
  );
}

/** A folded row of the panel, like the advanced section: the title on the left, a chevron on the right. */
function FoldTrigger({ label, ref }: { label: string; ref?: RefObject<HTMLButtonElement | null> }) {
  return (
    <CollapsibleTrigger
      ref={ref}
      className="group/trigger hover:bg-muted/50 focus-visible:focus-mark-inset flex w-full scroll-mt-4 items-center gap-3 px-4 py-3 text-left text-sm transition-colors outline-none"
    >
      <span className="flex-1 font-medium">{label}</span>
      <ChevronDownIcon aria-hidden className="text-muted-foreground size-4 shrink-0 transition-transform group-data-panel-open/trigger:rotate-180" />
    </CollapsibleTrigger>
  );
}

/** One system's path from the download to the app's own guide, numbered once, with a picture at each block. */
function DesktopGuide({ os, onSmartAppControl }: { os: DesktopOs; onSmartAppControl: () => void }) {
  const t = useTranslations('agents.install');
  const steps = OPEN_STEPS[os];
  return (
    <>
      <ol>
        <StepRow n={1} title={t('downloadTitle')}>
          {/* Plain links: these routes redirect to a release file, which Link would prefetch as a page. */}
          <a href={`/download/${os}`} className={buttonVariants({ className: 'mt-1' })} data-testid={`download-${os}`}>
            <DownloadIcon aria-hidden />
            {t(`desktop.${os}.download`)}
          </a>
          <p className="text-muted-foreground">{t(`desktop.${os}.file`)}</p>
        </StepRow>
      </ol>
      <div className="border-subtle bg-muted/40 flex flex-col gap-1 border-y p-4 text-sm @min-[46rem]:pl-13">
        <h3 className="font-semibold tracking-tight">{t('desktop.openStep')}</h3>
        <p className="text-muted-foreground max-w-[80ch]">
          {t(`desktop.${os}.why`)}{' '}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/download/checksums" className="text-link text-foreground">
            {t('desktop.checksums')}
          </a>
        </p>
      </div>
      <ol start={2}>
        {steps.map((step: OpenStep, index: number) => (
          <StepRow key={step.key} n={index + 2} title={t(`desktop.${step.key}.title`)} shot={step.shot}>
            <p>{t(`desktop.${step.key}.body`)}</p>
            {step.note ? <p className="text-muted-foreground">{t(`desktop.${step.note}`)}</p> : null}
            {step.sacLink ? (
              <p className="text-muted-foreground">
                <a
                  href="#install-smart-app-control"
                  className="text-link"
                  onClick={(event) => {
                    event.preventDefault();
                    onSmartAppControl();
                  }}
                >
                  {t('desktop.windows.sacLink')}
                </a>
              </p>
            ) : null}
          </StepRow>
        ))}
        <StepRow n={steps.length + 2} title={t('wizardTitle')}>
          <p>{t('wizardHint')}</p>
        </StepRow>
      </ol>
    </>
  );
}

/** What to do when Smart App Control blocks the installer: try the command line first, or turn it off. */
function SmartAppControl({ onAdvanced }: { onAdvanced: () => void }) {
  const t = useTranslations('agents.install.desktop.windows');
  return (
    <div className="grid items-start gap-x-6 gap-y-4 p-4 @min-[46rem]:grid-cols-[minmax(0,1fr)_26rem] @min-[46rem]:pl-13">
      <div className="flex max-w-136 flex-col gap-4 text-sm">
        <p>{t('sacIntro')}</p>
        <div className="flex flex-col items-start gap-1.5">
          <h4 className="font-medium">{t('sacTryTitle')}</h4>
          <p>{t('sacTryBody')}</p>
          <Button variant="outline" onClick={onAdvanced}>
            {t('sacTryAction')}
          </Button>
        </div>
        <div className="flex flex-col items-start gap-1.5">
          <h4 className="font-medium">{t('sacOffTitle')}</h4>
          <p>{t('sacOffBody')}</p>
          <Alert variant="warning" role="note" className="mt-0.5">
            <TriangleAlertIcon aria-hidden />
            <AlertTitle>{t('sacWarnTitle')}</AlertTitle>
            <AlertDescription>{t('sacWarnBody')}</AlertDescription>
          </Alert>
        </div>
      </div>
      <StepShot shot="windowsSmartAppControl" />
    </div>
  );
}

/**
 * How to put Gomfeed on a computer: download the app for the member's system and get past its first-open
 * warning, one numbered path with a picture at each screen that stops it; the one-line installs and
 * `gomfeed setup` stay under the advanced section.
 */
export function InstallPanel({ origin, os }: { origin: string; os?: DesktopOs }) {
  const t = useTranslations('agents.install');
  const [system, setSystem] = useState<DesktopOs>(os ?? 'mac');
  const [sacOpen, setSacOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [channel, setChannel] = useState<Channel>('macos');
  const sacTrigger = useRef<HTMLButtonElement>(null);
  const advancedTrigger = useRef<HTMLButtonElement>(null);

  return (
    <Tabs
      value={system}
      onValueChange={(value: DesktopOs) => {
        setSystem(value);
        setSacOpen(false);
      }}
    >
      <Panel className="@container">
        <PanelHead className="flex-wrap">
          <PanelTitle>{t('title')}</PanelTitle>
          <TabsList aria-label={t('system')}>
            {DESKTOP_OSES.map((value) => (
              <TabsTrigger key={value} value={value}>
                {t(`desktop.${value}.tab`)}
              </TabsTrigger>
            ))}
          </TabsList>
        </PanelHead>
        {os ? null : (
          <div className="border-subtle border-b p-4">
            <Alert variant="info" role="note">
              <InfoIcon aria-hidden />
              <AlertDescription>{t('otherSystem')}</AlertDescription>
            </Alert>
          </div>
        )}
        {DESKTOP_OSES.map((value) => (
          <TabsContent key={value} value={value}>
            <DesktopGuide
              os={value}
              onSmartAppControl={() => {
                setSacOpen(true);
                reveal(sacTrigger);
              }}
            />
          </TabsContent>
        ))}
        {system === 'windows' ? (
          <Collapsible open={sacOpen} onOpenChange={setSacOpen} className="border-subtle border-t">
            <FoldTrigger ref={sacTrigger} label={t('desktop.windows.sacTitle')} />
            <CollapsibleContent id="install-smart-app-control" className="border-subtle border-t">
              <SmartAppControl
                onAdvanced={() => {
                  setChannel('windows');
                  setAdvancedOpen(true);
                  reveal(advancedTrigger);
                }}
              />
            </CollapsibleContent>
          </Collapsible>
        ) : null}
        <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen} className="border-subtle border-t">
          <FoldTrigger ref={advancedTrigger} label={t('advanced')} />
          <CollapsibleContent className="border-subtle border-t">
            <PanelSection>
              <span className="text-sm font-medium">{t('installStep')}</span>
              <Tabs value={channel} onValueChange={(value: Channel) => setChannel(value)}>
                <TabsList aria-label={t('channel')}>
                  {CHANNELS.map((value) => (
                    <TabsTrigger key={value} value={value}>
                      {t(`channels.${value}.label`)}
                    </TabsTrigger>
                  ))}
                </TabsList>
                {CHANNELS.map((value) => (
                  <TabsContent key={value} value={value} className="flex flex-col gap-2 pt-1">
                    <span className="text-muted-foreground">{t(`channels.${value}.hint`)}</span>
                    <CommandRow command={installCommand(value, origin)} copyLabel={t('copyInstall')} testId={`install-${value}`} />
                  </TabsContent>
                ))}
              </Tabs>
            </PanelSection>
            <PanelSection className="text-sm">
              <span className="font-medium">{t('setupStep')}</span>
              <span className="text-muted-foreground">{t('setupHint')}</span>
              <CommandRow command={setupCommand(origin)} copyLabel={t('copySetup')} testId="install-setup" />
            </PanelSection>
          </CollapsibleContent>
        </Collapsible>
      </Panel>
    </Tabs>
  );
}
