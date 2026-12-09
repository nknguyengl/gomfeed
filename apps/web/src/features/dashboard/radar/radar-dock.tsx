'use client';

import type { Source } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';
import { type RefObject, useEffect, useRef } from 'react';

import { LinkButton } from '@/components/app/link-button';
import type { RadarLead } from '@/data/radar-view';
import { useWorkspaceMembers } from '@/features/leads/lead-members';

import { type OpenAt, RadarCard } from './radar-card';
import { useFlipList } from './use-flip-list';

export interface RadarDockProps {
  ws: string;
  /** The newest leads that pass the filter, as `dockLeads` picks them. */
  leads: readonly RadarLead[];
  /** Whether there is any lead to show at all, to tell "none yet" from "none in this filter". */
  anyToday: boolean;
  /** The day caught none, so these are the newest older leads. */
  older?: boolean;
  sources: readonly Source[];
  now: number;
  me: string | null;
  litId: string | null;
  onLight: (id: string | null) => void;
  onOpen: (id: string, at?: OpenAt) => void;
  /** Cards the arrival is animating, which the dock's own moves leave alone. */
  entering?: RefObject<ReadonlySet<string>>;
}

const NOBODY: RefObject<ReadonlySet<string>> = { current: new Set() };

/**
 * Marks the list while cards wait above or below its edges, so the stylesheet fades that edge and
 * the member sees the list goes on. Measured again when the list scrolls or its box or cards change.
 */
function useScrollEdges(list: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const mark = () => {
      el.toggleAttribute('data-more-above', el.scrollTop > 1);
      el.toggleAttribute('data-more-below', el.scrollTop + el.clientHeight < el.scrollHeight - 1);
    };
    mark();
    el.addEventListener('scroll', mark, { passive: true });
    const mutations = new MutationObserver(mark);
    mutations.observe(el, { childList: true });
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(mark);
    resize?.observe(el);
    return () => {
      el.removeEventListener('scroll', mark);
      mutations.disconnect();
      resize?.disconnect();
    };
  }, [list]);
}

/**
 * The leads just caught, newest first, each ready to answer or claim. One column in the narrow
 * column beside the radar, where the list scrolls under its heading when the column is shorter than
 * the cards; two and four across when it has the row to itself.
 */
export function RadarDock({ ws, leads, anyToday, older = false, sources, now, me, litId, onLight, onOpen, entering = NOBODY }: RadarDockProps) {
  const t = useTranslations('dashboard.radar.dock');
  const members = useWorkspaceMembers(ws);
  const list = useRef<HTMLUListElement>(null);
  useFlipList(list, leads.map((lead) => lead.id), entering);
  useScrollEdges(list);
  return (
    <section aria-labelledby="radar-dock-title" className="@container flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <div className="flex items-center gap-2.5">
        <h2 id="radar-dock-title" className="text-base font-semibold">
          {t(older ? 'olderTitle' : 'title')}
        </h2>
        <span className="text-muted-foreground text-sm max-md:hidden @max-xl:hidden">{t(older ? 'olderNote' : 'note')}</span>
        <LinkButton variant="ghost" href={`/w/${ws}/leads`} className="ms-auto">
          {t('all')}
        </LinkButton>
      </div>
      <ul
        ref={list}
        data-slot="radar-dock"
        aria-labelledby="radar-dock-title"
        className="radar-dock-list relative -m-1 grid min-h-0 flex-1 auto-rows-max grid-cols-1 gap-3 overflow-y-auto p-1 @xl:grid-cols-2 @5xl:grid-cols-4 max-md:-mx-4 max-md:flex max-md:snap-x max-md:snap-mandatory max-md:overflow-x-auto max-md:px-4 max-md:pb-1.5 max-md:[scrollbar-width:none] max-md:*:shrink-0 max-md:*:basis-[86%] max-md:*:snap-center"
      >
        {leads.length ? (
          leads.map((lead) => (
            <RadarCard key={lead.id} ws={ws} lead={lead} sources={sources} now={now} me={me} members={members} lit={litId === lead.id} onLight={onLight} onOpen={onOpen} />
          ))
        ) : (
          <li className="text-muted-foreground col-span-full rounded-xl border border-dashed px-4 py-6 text-center text-sm max-md:basis-full">
            {t(anyToday ? 'filteredEmpty' : 'empty')}
          </li>
        )}
      </ul>
    </section>
  );
}
