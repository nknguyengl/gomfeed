"use client";

import type { DateRange } from "react-day-picker";

import { type Column, type RowData, Subscribe } from "@tanstack/react-table";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { enUS, vi } from "react-day-picker/locale";
import * as React from "react";

import type { DataTableFeatures } from "@/lib/data-table-features";

import { formatDate, type Formatter } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { ActiveFilterChip, useFilterDisplayMode } from "@/components/data-table/mobile-filters";
import { FILTER_TRIGGER_CLASS } from "@/components/data-table/filter-trigger";
import { Calendar } from "@/components/ui/calendar";
import { useDirection } from "@/components/ui/direction";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { XCircle, CalendarIcon } from "lucide-react";

type DateSelection = Date[] | DateRange;

interface DataTableDateFilterProps<TData extends RowData> {
  column: Column<DataTableFeatures, TData>;
  title?: string;
  multiple?: boolean;
}

export function DataTableDateFilter<TData extends RowData>({
  column,
  ...props
}: DataTableDateFilterProps<TData>) {
  return (
    <Subscribe
      source={column.table.atoms.columnFilters}
      selector={() => column.getFilterValue()}
    >
      {(filterValue) => (
        <DataTableDateFilterContent
          column={column}
          columnFilterValue={filterValue}
          {...props}
        />
      )}
    </Subscribe>
  );
}

function DataTableDateFilterContent<TData extends RowData>({
  column,
  title = column.columnDef.meta?.label ?? column.id,
  multiple,
  columnFilterValue,
}: DataTableDateFilterProps<TData> & {
  columnFilterValue: unknown;
}) {
  const dir = useDirection();
  const mode = useFilterDisplayMode();
  const t = useTranslations("table.filter");
  const format = useFormatter();
  const calendarLocale = useLocale() === "en" ? enUS : vi;
  const selectedDates = React.useMemo<DateSelection>(() => {
    if (!columnFilterValue) {
      return multiple ? { from: undefined, to: undefined } : [];
    }

    const timestamps = parseColumnFilterValue(columnFilterValue);
    if (multiple) {
      return {
        from: parseAsDate(timestamps[0]),
        to: parseAsDate(timestamps[1]),
      };
    }

    const date = parseAsDate(timestamps[0]);
    return date ? [date] : [];
  }, [columnFilterValue, multiple]);

  const onSelect = React.useCallback(
    (date: Date | DateRange | undefined) => {
      if (!date) {
        column.setFilterValue(undefined);
        return;
      }

      if (multiple && !("getTime" in date)) {
        const from = date.from ?? date.to;
        const to = date.to ?? date.from;
        if (!from || !to) {
          column.setFilterValue(undefined);
        } else if (from.toDateString() === to.toDateString()) {
          column.setFilterValue(from.getTime());
        } else {
          column.setFilterValue([from.getTime(), to.getTime()]);
        }
      } else if (!multiple && "getTime" in date) {
        column.setFilterValue(date.getTime());
      }
    },
    [column, multiple],
  );

  const onReset = React.useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation();
      column.setFilterValue(undefined);
    },
    [column],
  );

  const hasValue = getIsDateRange(selectedDates)
    ? Boolean(selectedDates.from || selectedDates.to)
    : selectedDates.length > 0;
  const dateText = getIsDateRange(selectedDates)
    ? formatDateRange(format, selectedDates)
    : selectedDates[0]
      ? formatDate(format, selectedDates[0])
      : "";

  const label = (
    <span className="flex min-w-0 items-center gap-2">
      <bdi className="truncate">{title}</bdi>
      {hasValue && (
        <>
          <Separator
            orientation="vertical"
            className="mx-0.5 data-vertical:h-4 data-vertical:self-center"
          />
          <bdi className="truncate">{dateText}</bdi>
        </>
      )}
    </span>
  );

  // Beside the phone's filter button a date shows only once it is set, as a chip that clears it.
  if (mode === "chips") {
    return hasValue ? (
      <ActiveFilterChip title={title} label={dateText} onRemove={() => column.setFilterValue(undefined)} />
    ) : null;
  }

  return (
    <Popover>
      <PopoverTrigger
        render={<Button variant="outline" className={FILTER_TRIGGER_CLASS} />}
      >
        {hasValue ? (
          <span
            aria-hidden="true"
            className="rounded-sm opacity-70 transition-opacity hover:opacity-100"
            onClick={onReset}
          >
            <XCircle
            />
          </span>
        ) : (
          <CalendarIcon
          />
        )}
        {label}
      </PopoverTrigger>
      <PopoverContent
        aria-label={t("label", { title })}
        dir={dir}
        className="w-auto p-0"
        align="start"
      >
        {multiple ? (
          <Calendar
            autoFocus
            captionLayout="dropdown"
            locale={calendarLocale}
            mode="range"
            selected={
              getIsDateRange(selectedDates)
                ? selectedDates
                : { from: undefined, to: undefined }
            }
            onSelect={onSelect}
          />
        ) : (
          <Calendar
            captionLayout="dropdown"
            locale={calendarLocale}
            mode="single"
            selected={
              !getIsDateRange(selectedDates) ? selectedDates[0] : undefined
            }
            onSelect={onSelect}
          />
        )}
        {hasValue && (
          <div className="border-t p-3">
            <Button
              aria-label={t("clearNamed", { title })}
              variant="outline"
              className="w-full"
              onClick={onReset}
            >
              {t("clear")}
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function parseColumnFilterValue(value: unknown) {
  if (Array.isArray(value)) {
    return value.map((item) =>
      typeof item === "number" || typeof item === "string" ? item : undefined,
    );
  }
  if (typeof value === "string" || typeof value === "number") return [value];
  return [];
}

function parseAsDate(timestamp: number | string | undefined): Date | undefined {
  if (!timestamp) return undefined;
  const numericTimestamp =
    typeof timestamp === "string" ? Number(timestamp) : timestamp;
  const date = new Date(numericTimestamp);
  return !Number.isNaN(date.getTime()) ? date : undefined;
}

function getIsDateRange(value: DateSelection): value is DateRange {
  return !Array.isArray(value);
}

function formatDateRange(format: Formatter, range: DateRange) {
  if (range.from && range.to) {
    if (range.from.toDateString() === range.to.toDateString()) {
      return formatDate(format, range.from);
    }
    return `${formatDate(format, range.from)} - ${formatDate(format, range.to)}`;
  }
  const date = range.from ?? range.to;
  return date ? formatDate(format, date) : "";
}
