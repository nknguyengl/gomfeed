"use client";

import type * as React from "react";

import { type Column, type RowData, Subscribe } from "@tanstack/react-table";
import { useFormatter, useTranslations } from "next-intl";

import type { DataTableFeatures } from "@/lib/data-table-features";
import type { ColumnSelectOption } from "@/lib/data-table-types";

import { Button } from "@/components/ui/button";
import {
  ActiveFilterChips,
  FilterChipGroup,
  MAX_CHIP_CHOICES,
  useFilterDisplayMode,
} from "@/components/data-table/mobile-filters";
import { FILTER_TRIGGER_CLASS } from "@/components/data-table/filter-trigger";
import { useDirection } from "@/components/ui/direction";
import {
  Faceted,
  FacetedBadge,
  FacetedBadgeList,
  FacetedClear,
  FacetedContent,
  FacetedEmpty,
  FacetedGroup,
  FacetedInput,
  FacetedItem,
  FacetedItemIndicator,
  FacetedList,
  FacetedTrigger,
  FacetedValue,
} from "@/components/ui/faceted";
import { Separator } from "@/components/ui/separator";
import { XCircle, PlusCircle } from "lucide-react";

interface DataTableFacetedFilterProps<TData extends RowData, TValue> {
  column?: Column<DataTableFeatures, TData, TValue>;
  title?: string;
  options: ColumnSelectOption[];
  multiple?: boolean;
}

/** A column's select filter, kept in the column filters the data-table hook writes to the URL. */
export function DataTableFacetedFilter<TData extends RowData, TValue>({
  column,
  title = column?.columnDef.meta?.label ?? column?.id,
  ...props
}: DataTableFacetedFilterProps<TData, TValue>) {
  if (!column) {
    return <FacetedFilter title={title} value={[]} onValueChange={() => {}} {...props} />;
  }

  return (
    <Subscribe
      source={column.table.atoms.columnFilters}
      selector={() => column.getFilterValue()}
    >
      {(filterValue) => (
        <FacetedFilter
          title={title}
          value={
            Array.isArray(filterValue)
              ? filterValue.filter((value): value is string => typeof value === "string")
              : []
          }
          onValueChange={(values) =>
            column.setFilterValue(values.length > 0 ? values : undefined)
          }
          {...props}
        />
      )}
    </Subscribe>
  );
}

export interface FacetedFilterProps {
  title?: string;
  options: ColumnSelectOption[];
  multiple?: boolean;
  /** The chosen values; none means the filter is off. */
  value: readonly string[];
  onValueChange: (values: string[]) => void;
}

/**
 * Every filter of a table's toolbar: a column's, or one a screen keeps in its own URL keys, so both
 * look and clear the same way. A single-choice filter takes at most one value. Inside the phone's
 * filter sheet it shows as a group of chips, and beside the sheet's button as the values in force.
 */
export function FacetedFilter(props: FacetedFilterProps) {
  const mode = useFilterDisplayMode();
  if (mode === "chips") return <ActiveFilterChips {...props} />;
  if (mode === "groups" && props.options.length <= MAX_CHIP_CHOICES) return <FilterChipGroup {...props} />;
  return <FacetedFilterPopover {...props} />;
}

function FacetedFilterPopover({
  title,
  options,
  multiple = false,
  value: selectedValues,
  onValueChange: setValues,
}: FacetedFilterProps) {
  const t = useTranslations("table.filter");
  const format = useFormatter();
  const dir = useDirection();
  const hasSelection = selectedValues.length > 0;

  function onValueChange(value: string | string[] | undefined) {
    setValues(Array.isArray(value) ? value : value ? [value] : []);
  }

  function onReset(event: React.MouseEvent) {
    event.stopPropagation();
    setValues([]);
  }

  return (
    <Faceted
      value={multiple ? [...selectedValues] : selectedValues[0]}
      onValueChange={onValueChange}
      items={options}
      multiple={multiple}
    >
      <FacetedTrigger
        render={<Button variant="outline" className={FILTER_TRIGGER_CLASS} />}
      >
        {hasSelection ? (
          <span
            aria-hidden="true"
            className="rounded-sm opacity-70 transition-opacity hover:opacity-100"
            onClick={onReset}
          >
            <XCircle
            />
          </span>
        ) : (
          <PlusCircle
          />
        )}
        <bdi className="truncate">{title}</bdi>
        {hasSelection && (
          <>
            <Separator
              orientation="vertical"
              className="mx-0.5 data-vertical:h-4 data-vertical:self-center"
            />
            <FacetedValue>
              {(selected) => (
                <FacetedBadgeList className="min-w-0 flex-nowrap">
                  {selected.length > 2 ? (
                    <FacetedBadge>
                      <bdi>{t("selected", { count: selected.length })}</bdi>
                    </FacetedBadge>
                  ) : (
                    selected.map((item) => (
                      <FacetedBadge
                        key={item.value}
                        className="max-w-40"
                        title={item.label}
                      >
                        <bdi className="truncate">{item.label}</bdi>
                      </FacetedBadge>
                    ))
                  )}
                </FacetedBadgeList>
              )}
            </FacetedValue>
          </>
        )}
      </FacetedTrigger>
      <FacetedContent
        aria-label={t("label", { title: title ?? "" })}
        dir={dir}
        className="w-auto max-w-80 min-w-50"
      >
        <FacetedInput placeholder={title} />
        <FacetedList className="max-h-full">
          <FacetedEmpty>{t("noResults")}</FacetedEmpty>
          <FacetedGroup className="max-h-75 scroll-py-1 overflow-x-hidden overflow-y-auto">
            {options.map((option) => (
              <FacetedItem key={option.value} value={option.value}>
                {option.icon && <option.icon />}
                <bdi className="flex-1 truncate" title={option.label}>
                  {option.label}
                </bdi>
                <FacetedItemIndicator>
                  {option.count === undefined ? null : format.number(option.count)}
                </FacetedItemIndicator>
              </FacetedItem>
            ))}
          </FacetedGroup>
          <FacetedClear>{t("clearAll")}</FacetedClear>
        </FacetedList>
      </FacetedContent>
    </Faceted>
  );
}
