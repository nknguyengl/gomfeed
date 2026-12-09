'use client';

import type { Item } from '@gomfeed/contracts';
import { ExternalLinkIcon, MousePointerClickIcon, SearchXIcon, XIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';

import { ChannelChip } from '@/components/app/channel-chip';
import { DetailAside, DetailPlaceholder } from '@/components/app/detail-split';
import { KvList } from '@/components/app/kv-list';
import { Panel, PanelHead, PanelSection, PanelTitle } from '@/components/app/panel';
import { Button, buttonVariants } from '@/components/ui/button';
import { formatDateTime } from '@/lib/format';
import { isWebUrl } from '@/lib/web-url';

import { authorOf } from './item-labels';
import { ItemTopics } from './item-topics';
import { ItemVersions } from './item-versions';

function ItemBody({ ws, item }: { ws: string; item: Item }) {
  const t = useTranslations();
  const format = useFormatter();
  return (
    <>
      <PanelSection className="gap-4">
        {isWebUrl(item.url) ? (
          <a
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({ variant: 'outline', size: 'sm', className: 'self-start' })}
          >
            <ExternalLinkIcon data-icon="inline-start" aria-hidden />
            {t('items.detail.open')}
          </a>
        ) : null}
        <KvList
          entries={[
            { key: 'channel', label: t('items.detail.channel'), value: <ChannelChip channel={item.channel} /> },
            { key: 'author', label: t('items.detail.author'), value: <span className="font-medium">{authorOf(item, t('common.anonymous'))}</span> },
            {
              key: 'posted',
              label: t('items.detail.posted'),
              value: item.postedAt ? (
                <time dateTime={item.postedAt} className="tabular-nums text-xs">
                  {formatDateTime(format, item.postedAt)}
                </time>
              ) : (
                '—'
              ),
            },
            { key: 'nativeId', label: t('items.detail.nativeId'), value: <code className="font-mono text-xs break-all">{item.nativeId}</code> },
            { key: 'topics', label: t('items.detail.topics'), value: <ItemTopics topics={item.topics} /> },
          ]}
        />
      </PanelSection>
      <PanelSection className="gap-2">
        <h3 className="text-muted-foreground text-xs font-medium">{t('items.detail.text')}</h3>
        <p className="text-sm leading-relaxed whitespace-pre-line">{item.text}</p>
        {item.versionCount > 0 ? <ItemVersions key={item.id} ws={ws} itemId={item.id} nativeId={item.nativeId} count={item.versionCount} /> : null}
      </PanelSection>
    </>
  );
}

export interface ItemDetailProps {
  ws: string;
  /** The id in `?item=`, null when no row is picked. */
  selectedId: string | null;
  /** The picked item among the pages loaded, or null when it is not among them. */
  item: Item | null;
  onClose: () => void;
}

/**
 * The picked item beside the list. The hub has no read for one item, so it comes from the pages
 * already loaded; an id outside them says so instead of guessing.
 */
export function ItemDetail({ ws, selectedId, item, onClose }: ItemDetailProps) {
  const t = useTranslations();

  return (
    <DetailAside label={t('items.detail.label')} selectedId={selectedId} onClose={onClose}>
      <Panel>
        <PanelHead>
          <PanelTitle>{t('items.detail.title')}</PanelTitle>
          {selectedId ? (
            <Button variant="ghost" size="icon" onClick={onClose} aria-label={t('common.close')}>
              <XIcon aria-hidden />
            </Button>
          ) : null}
        </PanelHead>
        {item ? (
          <ItemBody ws={ws} item={item} />
        ) : (
          <PanelSection>
            {selectedId ? (
              <DetailPlaceholder icon={<SearchXIcon aria-hidden />} title={t('items.detail.missing')} description={t('items.detail.missingDescription')} />
            ) : (
              <DetailPlaceholder icon={<MousePointerClickIcon aria-hidden />} title={t('items.detail.none')} description={t('items.detail.noneDescription')} />
            )}
          </PanelSection>
        )}
      </Panel>
    </DetailAside>
  );
}
