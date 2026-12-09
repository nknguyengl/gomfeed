'use client';

import { SlidersHorizontalIcon, XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useId, useMemo, useState } from 'react';

import type { FacetedFilterProps } from '@/components/data-table/data-table-faceted-filter';
import { Button } from '@/components/ui/button';
import { Sheet, SheetClose, SheetContent, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Toggle } from '@/components/ui/toggle';
import { cn } from '@/lib/utils';

type FilterDisplay = { mode: 'groups' } | { mode: 'chips'; report: (id: string, count: number) => void };

const FilterDisplayContext = createContext<FilterDisplay | null>(null);
const GROUPS: FilterDisplay = { mode: 'groups' };

/**
 * Where a filter control is being shown: in a toolbar as itself, in the phone sheet as a group of
 * choices, or beside the sheet's button as the values in force.
 */
export function useFilterDisplayMode(): 'toolbar' | 'groups' | 'chips' {
  return useContext(FilterDisplayContext)?.mode ?? 'toolbar';
}

/** A select filter small enough to show every choice at once does so in the sheet; a longer one keeps its searchable list. */
export const MAX_CHIP_CHOICES = 12;

function toggled(filter: FacetedFilterProps, value: string): string[] {
  if (filter.value.includes(value)) return filter.value.filter((chosen) => chosen !== value);
  return filter.multiple ? [...filter.value, value] : [value];
}

/** One filter in the phone sheet: its title over every choice as a chip; a tap applies it. */
export function FilterChipGroup(filter: FacetedFilterProps) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-2">
      <p id={id} className="text-muted-foreground text-sm">
        {filter.title}
      </p>
      <div className="flex flex-wrap gap-2">
        {filter.options.map((option) => (
          <Toggle
            key={option.value}
            variant="outline"
            pressed={filter.value.includes(option.value)}
            onPressedChange={() => filter.onValueChange(toggled(filter, option.value))}
            className="aria-pressed:border-foreground aria-pressed:bg-secondary h-10 max-w-full rounded-full px-3.5 font-normal aria-pressed:font-medium"
          >
            <bdi className="truncate">{option.label}</bdi>
          </Toggle>
        ))}
      </div>
    </div>
  );
}

/** A value in force beside the sheet's button; a tap removes it. */
export function ActiveFilterChip({ title, label, onRemove }: { title: string; label: string; onRemove: () => void }) {
  const t = useTranslations('table.filters');
  return (
    <li className="shrink-0">
      <button
        type="button"
        aria-label={t('remove', { title, value: label })}
        onClick={onRemove}
        className="bg-secondary focus-visible:focus-mark flex h-8 items-center gap-1 rounded-full ps-3 pe-2 text-sm outline-none"
      >
        <bdi>{label}</bdi>
        <XIcon aria-hidden className="text-muted-foreground size-3.5" />
      </button>
    </li>
  );
}

/** Tells the sheet's button how many values a control shown beside it holds; it does nothing anywhere else. */
export function useReportActiveFilters(count: number) {
  const display = useContext(FilterDisplayContext);
  const id = useId();
  const report = display?.mode === 'chips' ? display.report : undefined;
  useEffect(() => {
    report?.(id, count);
    return () => report?.(id, 0);
  }, [report, id, count]);
}

/** A select filter's values in force as chips; it tells the sheet's button how many there are. */
export function ActiveFilterChips(filter: FacetedFilterProps) {
  useReportActiveFilters(filter.value.length);

  return filter.value.map((value) => (
    <ActiveFilterChip
      key={value}
      title={filter.title ?? ''}
      label={filter.options.find((option) => option.value === value)?.label ?? value}
      onRemove={() => filter.onValueChange(toggled(filter, value))}
    />
  ));
}

export interface MobileFiltersProps {
  /** The filter controls, as a toolbar holds them; each shows itself as a group in the sheet and as chips beside the button. */
  children: ReactNode;
  /** Controls with no chip form (a text or number box), shown in the sheet only. */
  sheetOnly?: ReactNode;
  /** A search box, on the button's row ahead of it; the chips then take a row of their own. */
  lead?: ReactNode;
  /** The screen's buttons: after the filter button when no search box leads, else a row of their own under it. */
  actions?: ReactNode;
  /** Filters in force that the controls in `children` do not count themselves. */
  extraActive?: number;
  /** Whether there is anything to reset; by default, whether a filter is in force. */
  canReset?: boolean;
  onReset: () => void;
}

/**
 * A toolbar's filters on a phone: one button that opens them all in a sheet from the bottom, and
 * the values in force as chips, each removed by a tap. A choice applies as it is made, so the list
 * behind the sheet is already the result.
 */
export function MobileFilters({ children, sheetOnly, lead, actions, extraActive = 0, canReset, onReset }: MobileFiltersProps) {
  const t = useTranslations('table');
  const [counts, setCounts] = useState<Record<string, number>>({});
  const report = useCallback((id: string, count: number) => setCounts((all) => (all[id] === count ? all : { ...all, [id]: count })), []);
  const chips = useMemo<FilterDisplay>(() => ({ mode: 'chips', report }), [report]);
  const chipCount = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const active = chipCount + extraActive;

  const sheet = (
    <Sheet>
      <SheetTrigger render={<Button variant="outline" className="shrink-0" />}>
        <SlidersHorizontalIcon aria-hidden />
        {t('filters.title')}
        {active ? (
          <span className="bg-primary text-primary-foreground grid h-5 min-w-5 place-items-center rounded-full px-1 text-xs tabular-nums">
            <span className="sr-only">{t('filters.active', { count: active })}</span>
            <span aria-hidden>{active}</span>
          </span>
        ) : null}
      </SheetTrigger>
      <SheetContent side="bottom" showCloseButton={false} className="max-h-[85dvh] gap-0 rounded-t-xl">
        <SheetHeader className="flex-row items-center justify-between gap-2 pb-2">
          <SheetTitle>{t('filters.title')}</SheetTitle>
          <Button variant="ghost" disabled={!(canReset ?? active > 0)} onClick={onReset}>
            {t('toolbar.reset')}
          </Button>
        </SheetHeader>
        <div className="flex min-h-0 flex-col items-start gap-5 overflow-y-auto px-4 py-2 *:max-w-full">
          <FilterDisplayContext value={GROUPS}>
            {sheetOnly}
            {children}
          </FilterDisplayContext>
        </div>
        <SheetFooter className="pb-[max(1rem,env(safe-area-inset-bottom))]">
          <SheetClose render={<Button />}>{t('filters.show')}</SheetClose>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );

  // The chips stay mounted while none shows, so each control can say how many values it holds; the empty row takes no room.
  const stacked = Boolean(lead || actions);
  const row = (
    <ul
      aria-label={t('filters.inForce')}
      className={
        stacked
          ? '-mx-4 flex items-center gap-2 overflow-x-auto mask-[linear-gradient(to_right,black_calc(100%-1.5rem),transparent)] px-4 py-1 [scrollbar-width:none] empty:hidden'
          : '-me-4 flex min-w-0 flex-1 items-center gap-2 overflow-x-auto mask-[linear-gradient(to_right,transparent,black_0.75rem,black_calc(100%-1.5rem),transparent)] px-3 py-1 [scrollbar-width:none] empty:hidden'
      }
    >
      <FilterDisplayContext value={chips}>{children}</FilterDisplayContext>
    </ul>
  );

  if (!stacked) {
    return (
      <div className="flex items-center">
        {sheet}
        {row}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        {lead ? <div className="min-w-0 flex-1">{lead}</div> : null}
        {sheet}
        {lead || !actions ? null : <ToolbarActionsRow className="ms-auto">{actions}</ToolbarActionsRow>}
      </div>
      {lead && actions ? <ToolbarActionsRow>{actions}</ToolbarActionsRow> : null}
      {row}
    </div>
  );
}

/** A screen's buttons on a phone toolbar: one row that scrolls sideways and never wraps. */
export function ToolbarActionsRow({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex min-w-0 items-center gap-2 overflow-x-auto [scrollbar-width:none] *:shrink-0', className)}>{children}</div>;
}
