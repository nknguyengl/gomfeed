import { CHANNELS } from '@gomfeed/contracts';
import { InboxIcon, InfoIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { type ReactNode, Suspense } from 'react';

import { ChannelChip } from '@/components/app/channel-chip';
import { KvList } from '@/components/app/kv-list';
import { StreamChip } from '@/components/app/live-chip';
import { LocaleSwitcher } from '@/components/app/locale-switcher';
import { Panel, PanelFoot, PanelHead, PanelSection, PanelTitle } from '@/components/app/panel';
import { Score } from '@/components/app/score';
import { StatCard } from '@/components/app/stat-card';
import { StatusBadge } from '@/components/app/status-badge';
import { ThemeToggle } from '@/components/app/theme-toggle';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { PillsExample, SegmentedExample } from '@/features/kit/controls-example';
import { KitSection } from '@/features/kit/kit-section';
import { OverlaysExample } from '@/features/kit/overlays-example';
import { SampleTable } from '@/features/kit/sample-table';
import { StatesExample } from '@/features/kit/states-example';
import { UrlStateExample } from '@/features/kit/url-state-example';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('kit');
  return { title: t('title') };
}

const BUTTON_VARIANTS = ['default', 'outline', 'secondary', 'ghost', 'destructive'] as const;
const BUTTON_SIZES = ['sm', 'default', 'lg'] as const;
const TONES = ['ok', 'warn', 'err', 'info', 'off'] as const;

const SWATCHES = [
  ['background', 'bg-background'],
  ['card', 'bg-card'],
  ['muted', 'bg-muted'],
  ['secondary', 'bg-secondary'],
  ['sidebar', 'bg-sidebar'],
  ['primary', 'bg-primary'],
  ['brand', 'bg-brand'],
  ['destructive', 'bg-destructive'],
  ['success', 'bg-success'],
  ['warning', 'bg-warning'],
  ['info', 'bg-info'],
  ['border', 'bg-border'],
] as const;

const TYPE_SCALE = [
  ['text-display', 'display'],
  ['text-h1', 'h1'],
  ['text-h2', 'h2'],
  ['text-body', 'body'],
  ['text-sm', 'control'],
  ['text-xs', 'meta'],
] as const;

// Section order, shared by the table of contents and the anchors it links to.
const SECTIONS = ['palette',  'type',  'radius',  'buttons',  'tones',  'inputs',  'urlState',  'containers',  'table',  'pills',  'segmented',  'chips',  'stats',  'states',  'overlays',  'alerts',  'deviations'] as const;

const RADII = ['rounded-xs', 'rounded-sm', 'rounded-md', 'rounded-lg', 'rounded-xl', 'rounded-full'] as const;
const GAPS = ['gap-1', 'gap-2', 'gap-3', 'gap-4', 'gap-6'] as const;

const DEVIATIONS = ['contentWidth', 'detailDialog', 'minText', 'mobileInput', 'focusInset', 'selectedTint', 'disabledOpacity', 'placeholder'] as const;
const CLI_EDITS = ['button', 'focusMark', 'inputFocus', 'card', 'sidebar', 'empty', 'toast', 'useMobile', 'dataTable'] as const;

// Channel names are machine values and stay as the contracts spell them.
const CHANNEL_OPTIONS = CHANNELS.map((channel) => ({ value: channel, label: channel }));

const code = (chunks: ReactNode) => <code className="font-mono text-xs">{chunks}</code>;

/**
 * A showcase of the components as themed by the design tokens, in the current theme and language.
 * It is a tool for building the app, so only a development server serves it.
 */
export default async function KitPage() {
  if (process.env.NODE_ENV !== 'development') notFound();
  const t = await getTranslations('kit');
  const tCommon = await getTranslations('common');
  const sample = t('sample');

  return (
    <main id="kit" className="flex w-full flex-col gap-10 px-4 py-8 sm:px-6">
      <header className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-h1 font-medium tracking-[-0.01em]">{t('title')}</h1>
          <p className="text-muted-foreground text-sm">{t('description')}</p>
        </div>
        <div className="flex items-center gap-3">
          {/* useQueryState reads the search params, which only exist per request. */}
          <LocaleSwitcher />
          <ThemeToggle />
        </div>
      </header>

      <div className="grid gap-10 lg:grid-cols-[12rem_minmax(0,1fr)]">
        <nav aria-label={t('toc')} className="sticky top-8 hidden self-start lg:block">
          <ul className="-mx-2 flex flex-col gap-0.5 text-sm">
            {SECTIONS.map((id) => (
              <li key={id}>
                <a
                  href={`#${id}`}
                  className="text-muted-foreground hover:text-foreground hover:bg-accent focus-visible:focus-mark block rounded-md px-2 py-1 transition-colors"
                >
                  {t(`${id}.title`)}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="flex min-w-0 flex-col gap-8">
          <KitSection id="palette" title={t('palette.title')}>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
              {SWATCHES.map(([name, className]) => (
                <div key={name} className="flex flex-col gap-1">
                  <div className={`h-12 rounded-md border ${className}`} />
                  <span className="text-muted-foreground font-mono text-xs">{name}</span>
                </div>
              ))}
            </div>
          </KitSection>

          <KitSection id="type" title={t('type.title')} description={t('type.description')}>
            <div className="flex flex-col gap-3">
              {TYPE_SCALE.map(([className, step]) => (
                <div key={className} className="flex flex-col gap-0.5">
                  <span className="text-muted-foreground font-mono text-xs">{t(`type.${step}`)}</span>
                  <p className={className}>{sample}</p>
                </div>
              ))}
              <p className="font-mono text-sm">{t('type.mono')}</p>
            </div>
          </KitSection>

          <KitSection id="radius" title={t('radius.title')} description={t('radius.description')}>
            <div className="flex flex-wrap items-end gap-4">
              {RADII.map((radius) => (
                <div key={radius} className="flex flex-col items-center gap-1">
                  <div className={`bg-muted size-14 border ${radius}`} />
                  <span className="text-muted-foreground font-mono text-xs">{radius}</span>
                </div>
              ))}
            </div>
            <div className="flex flex-col gap-2">
              {GAPS.map((gap) => (
                <div key={gap} className="flex items-center gap-3">
                  <span className="text-muted-foreground w-12 font-mono text-xs">{gap}</span>
                  <div className={`flex ${gap}`}>
                    <span className="bg-primary size-4 rounded-sm" />
                    <span className="bg-primary size-4 rounded-sm" />
                    <span className="bg-primary size-4 rounded-sm" />
                  </div>
                </div>
              ))}
            </div>
          </KitSection>

          <KitSection id="buttons" title={t('buttons.title')} description={t('buttons.description')}>
            <div className="flex flex-col gap-3">
              {BUTTON_SIZES.map((size) => (
                <div key={size} className="flex flex-wrap items-center gap-2">
                  {BUTTON_VARIANTS.map((variant) => (
                    <Button key={variant} variant={variant} size={size}>
                      {variant === 'destructive' ? <Trash2Icon data-icon="inline-start" aria-hidden /> : null}
                      {variant} · {size}
                    </Button>
                  ))}
                  <Button size={size === 'sm' ? 'icon-sm' : size === 'lg' ? 'icon-lg' : 'icon'} aria-label={tCommon('addSource')}>
                    <PlusIcon aria-hidden />
                  </Button>
                </div>
              ))}
              <p className="text-sm">
                {t.rich('buttons.inlineLink', {
                  link: (chunks) => (
                    <a className="text-link underline-offset-4 hover:underline" href="#kit">
                      {chunks}
                    </a>
                  ),
                })}
              </p>
            </div>
          </KitSection>

          <KitSection id="tones" title={t('tones.title')} description={t('tones.description')}>
            <div className="flex flex-wrap items-center gap-2">
              {TONES.map((tone) => (
                <StatusBadge key={tone} tone={tone}>
                  {t(`tones.${tone}`)}
                </StatusBadge>
              ))}
            </div>
          </KitSection>

          <KitSection id="inputs" title={t('inputs.title')}>
            <div className="grid max-w-md gap-4">
              <div className="flex flex-col gap-2">
                <Label htmlFor="kit-name">{t('inputs.sourceName')}</Label>
                <Input id="kit-name" placeholder={t('inputs.sourcePlaceholder')} />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="kit-channel">{t('inputs.channel')}</Label>
                <Select items={CHANNEL_OPTIONS} defaultValue="facebook">
                  <SelectTrigger id="kit-channel" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    <SelectGroup>
                      {CHANNEL_OPTIONS.map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center gap-2">
                <Switch id="kit-notify" defaultChecked />
                <Label htmlFor="kit-notify">{t('inputs.notify')}</Label>
              </div>
            </div>
          </KitSection>

          <KitSection id="urlState" title={t('urlState.title')} description={t('urlState.description')}>
            {/* useQueryStates reads the search params, which only exist per request. */}
            <Suspense>
              <UrlStateExample />
            </Suspense>
          </KitSection>

          <KitSection id="containers" title={t('containers.title')}>
            <div className="grid gap-4 md:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle>{t('containers.cardTitle')}</CardTitle>
                  <CardDescription>{t('containers.cardDescription')}</CardDescription>
                </CardHeader>
                <CardContent>
                  <p className="text-display font-medium tracking-[-0.01em] tabular-nums">1.284</p>
                </CardContent>
              </Card>
              <Panel>
                <PanelHead>
                  <PanelTitle>{t('containers.panelTitle')}</PanelTitle>
                </PanelHead>
                <PanelSection>
                  <p className="text-muted-foreground text-sm">{t('containers.panelDescription')}</p>
                  <p className="text-sm">{sample}</p>
                </PanelSection>
                <PanelFoot>{t('containers.panelFoot')}</PanelFoot>
              </Panel>
            </div>
          </KitSection>

          <KitSection id="table" title={t('table.title')} description={t('table.description')}>
            <SampleTable />
          </KitSection>

          <KitSection id="pills" title={t('pills.title')} description={t('pills.description')}>
            <PillsExample />
          </KitSection>

          <KitSection id="segmented" title={t('segmented.title')} description={t('segmented.description')}>
            <SegmentedExample />
          </KitSection>

          <KitSection id="chips" title={t('chips.title')} description={t('chips.description')}>
            <div className="flex flex-wrap items-center gap-4">
              <ChannelChip channel="facebook" action="group" />
              <ChannelChip channel="threads" action="search" />
              <ChannelChip channel="reddit" />
              <ChannelChip channel="x" action="feed" />
              <ChannelChip channel="instagram" />
              <ChannelChip channel="bluesky" />
              <ChannelChip channel="forum" action="board" />
              <ChannelChip channel="youtube" action="channel" />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Score score={0.92} />
              <Score score={0.8} />
              <Score score={0.64} />
              <Score score={0.07} />
              <Score score={null} />
              <StreamChip status="live" />
              <StreamChip status="connecting" />
              <StreamChip status="reconnecting" />
            </div>
          </KitSection>

          <KitSection id="stats" title={t('stats.title')}>
            <div className="grid gap-4 md:grid-cols-2">
              <StatCard icon={InboxIcon} label={t('stats.itemsLabel')} value="1.284" sub={t('stats.itemsSub')} />
              <Card>
                <CardContent>
                  <KvList
                    entries={[
                      { key: 'channel', label: t('stats.channel'), value: <ChannelChip channel="facebook" action="group" /> },
                      { key: 'author', label: t('stats.author'), value: 'Nguyễn Thị Hoa' },
                      { key: 'native', label: t('stats.nativeId'), value: <code className="font-mono text-xs">1029384756</code> },
                    ]}
                  />
                </CardContent>
              </Card>
            </div>
          </KitSection>

          <KitSection id="states" title={t('states.title')}>
            <StatesExample />
          </KitSection>

          <KitSection id="overlays" title={t('overlays.title')}>
            <OverlaysExample />
          </KitSection>

          <KitSection id="alerts" title={t('alerts.title')}>
            <div className="grid gap-3">
              <Alert variant="info">
                <InfoIcon aria-hidden />
                <AlertTitle>{t('alerts.infoTitle')}</AlertTitle>
                <AlertDescription>{t('alerts.infoBody')}</AlertDescription>
              </Alert>
              <Alert variant="destructive">
                <InfoIcon aria-hidden />
                <AlertTitle>{t('alerts.errorTitle')}</AlertTitle>
                <AlertDescription>{t('alerts.errorBody')}</AlertDescription>
              </Alert>
            </div>
          </KitSection>

          <KitSection id="deviations" title={t('deviations.title')} description={t('deviations.description')}>
            <ul className="flex max-w-prose list-disc flex-col gap-1 pl-5 text-sm">
              {DEVIATIONS.map((key) => (
                <li key={key}>{t(`deviations.${key}`)}</li>
              ))}
            </ul>
            <div className="flex flex-col gap-1">
              <h3 className="text-sm font-semibold">{t('deviations.editsTitle')}</h3>
              <p className="text-muted-foreground max-w-prose text-sm">{t('deviations.editsDescription')}</p>
              <ul className="flex max-w-prose list-disc flex-col gap-1 pl-5 text-sm">
                {CLI_EDITS.map((key) => (
                  <li key={key}>{t.rich(`deviations.${key}`, { code })}</li>
                ))}
              </ul>
            </div>
          </KitSection>
        </div>
      </div>
    </main>
  );
}
