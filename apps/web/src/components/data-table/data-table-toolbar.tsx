"use client";

import {
  type Column,
  type ReactTable,
  type RowData,
  Subscribe,
} from "@tanstack/react-table";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";
import * as React from "react";

import type { DataTableFeatures } from "@/lib/data-table-features";

import {
  getColumnNumberOptions,
  getColumnSelectOptions,
  getFilterVariant,
  getIsNumberRangeColumn,
} from "@/lib/data-table-utils";
import { DataTableDateFilter } from "@/components/data-table/data-table-date-filter";
import { DataTableFacetedFilter } from "@/components/data-table/data-table-faceted-filter";
import { DataTableSliderFilter } from "@/components/data-table/data-table-slider-filter";
import { MobileFilters, ToolbarActionsRow } from "@/components/data-table/mobile-filters";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group";
import { X } from "lucide-react";

interface DataTableToolbarProps<
  TData extends RowData,
> extends React.ComponentProps<"div"> {
  table: ReactTable<DataTableFeatures, TData, unknown>;
  globalFilterPlaceholder?: string;
  /** Filters of the caller's own, ahead of the column filters on the same row. */
  filters?: React.ReactNode;
  /** Whether the caller's own filters (and search) are set, so the reset shows for them too. */
  filtered?: boolean;
  /** Clears the caller's own filters along with the column filters. */
  onResetFilters?: () => void;
  /** The screen's buttons (reload, create); after the search box, and on a phone a row of their own under it. */
  actions?: React.ReactNode;
}

export function DataTableToolbar<TData extends RowData>({
  table,
  globalFilterPlaceholder,
  filters,
  filtered = false,
  onResetFilters,
  actions,
  children,
  className,
  ...props
}: DataTableToolbarProps<TData>) {
  const isMobile = useIsMobile();
  const columns = React.useMemo(
    () => table.getAllLeafColumns().filter((column) => column.getCanFilter()),
    [table],
  );

  function onReset() {
    table.resetColumnFilters(true);
    table.resetJoinOperator();
    table.resetGlobalFilter(true);
    onResetFilters?.();
  }

  if (isMobile) {
    const isChip = (column: Column<DataTableFeatures, TData>) => {
      const variant = column.columnDef.meta?.variant && getFilterVariant(column.columnDef.meta);
      return variant === "select" || variant === "boolean" || variant === "date";
    };
    // Select filters count their own values; a date or a typed filter is one each.
    const countsItself = (id: string) => {
      const meta = table.getColumn(id)?.columnDef.meta;
      const variant = meta?.variant && getFilterVariant(meta);
      return variant === "select" || variant === "boolean";
    };
    const searchBox = (
      <>
        {globalFilterPlaceholder && table.options.enableGlobalFilter !== false ? (
          <Subscribe source={table.atoms.globalFilter} selector={(globalFilter) => readFilterInputValue(globalFilter)}>
            {(globalFilter) => (
              <Input
                aria-label={globalFilterPlaceholder}
                placeholder={globalFilterPlaceholder}
                value={globalFilter}
                onChange={(event) => table.setGlobalFilter(event.target.value)}
                className="w-full text-ellipsis"
              />
            )}
          </Subscribe>
        ) : null}
        {children}
      </>
    );
    const hasSearch = Boolean(children) || Boolean(globalFilterPlaceholder && table.options.enableGlobalFilter !== false);

    return (
      <div data-slot="data-table-toolbar" className={cn("w-full p-1", className)} {...props}>
        {filters || columns.length > 0 ? (
          <table.Subscribe selector={(state) => state.columnFilters.filter((filter) => !countsItself(filter.id)).length}>
            {(extraActive) => (
              <table.Subscribe selector={(state) => filtered || state.columnFilters.length > 0 || Boolean(state.globalFilter)}>
                {(isFiltered) => (
                  <MobileFilters
                    lead={hasSearch ? searchBox : undefined}
                    actions={actions}
                    sheetOnly={columns
                      .filter((column) => !isChip(column))
                      .map((column) => (
                        <DataTableToolbarFilter key={column.id} column={column} />
                      ))}
                    extraActive={extraActive}
                    canReset={isFiltered}
                    onReset={onReset}
                  >
                    {filters}
                    {columns.filter(isChip).map((column) => (
                      <DataTableToolbarFilter key={column.id} column={column} />
                    ))}
                  </MobileFilters>
                )}
              </table.Subscribe>
            )}
          </table.Subscribe>
        ) : (
          <div className="flex flex-col gap-2">
            {searchBox}
            {actions ? <ToolbarActionsRow>{actions}</ToolbarActionsRow> : null}
          </div>
        )}
      </div>
    );
  }

  // Hidden by the stylesheet on a phone until the width is known, so the desktop row never flashes there.
  return (
    <div
      data-slot="data-table-toolbar"
      className={cn(
        "flex w-full flex-wrap items-start justify-between gap-2 p-1 max-md:hidden",
        className,
      )}
      {...props}
    >
      <div className="flex min-w-[min(100%,24rem)] flex-1 flex-wrap items-center gap-2">
        {globalFilterPlaceholder &&
        table.options.enableGlobalFilter !== false ? (
          <Subscribe
            source={table.atoms.globalFilter}
            selector={(globalFilter) => readFilterInputValue(globalFilter)}
          >
            {(globalFilter) => (
              <Input
                aria-label={globalFilterPlaceholder}
                placeholder={globalFilterPlaceholder}
                value={globalFilter}
                onChange={(event) => table.setGlobalFilter(event.target.value)}
                className="w-40 text-ellipsis lg:w-56"
              />
            )}
          </Subscribe>
        ) : null}
        {filters}
        {columns.map((column) => (
          <DataTableToolbarFilter key={column.id} column={column} />
        ))}
        <table.Subscribe
          selector={(state) =>
            filtered ||
            state.columnFilters.length > 0 ||
            Boolean(state.globalFilter)
          }
        >
          {(isFiltered) =>
            isFiltered && <DataTableResetButton onClick={onReset} />
          }
        </table.Subscribe>
      </div>
      {children || actions ? (
        <div className="ms-auto flex items-center gap-2">
          {children}
          {actions}
        </div>
      ) : null}
    </div>
  );
}

/** Clears every filter of a toolbar; shown only while one is set. */
export function DataTableResetButton({ onClick }: { onClick: () => void }) {
  const t = useTranslations("table.toolbar");
  return (
    <Button aria-label={t("resetFilters")} variant="outline" onClick={onClick}>
      <X />
      {t("reset")}
    </Button>
  );
}

interface DataTableToolbarFilterProps<TData extends RowData> {
  column: Column<DataTableFeatures, TData>;
}

function DataTableToolbarFilter<TData extends RowData>({
  column,
}: DataTableToolbarFilterProps<TData>) {
  const t = useTranslations("table.toolbar");
  const columnMeta = column.columnDef.meta;
  if (!columnMeta?.variant) return null;

  const title = columnMeta.label ?? column.id;
  const placeholder = columnMeta.placeholder ?? columnMeta.label;
  const filterVariant = getFilterVariant(columnMeta);

  switch (filterVariant) {
    case "text":
      return (
        <DataTableFilterInput
          column={column}
          aria-label={title}
          placeholder={placeholder}
          className="w-40 text-ellipsis lg:w-56"
        />
      );

    case "number": {
      if (getIsNumberRangeColumn(column)) {
        return <DataTableSliderFilter column={column} title={title} />;
      }

      return (
        <DataTableFilterInput
          column={column}
          type="number"
          inputMode="numeric"
          aria-label={title}
          placeholder={placeholder}
          unit={getColumnNumberOptions(columnMeta)?.unit}
          className="w-30"
        />
      );
    }

    case "date":
      return <DataTableDateFilter column={column} title={title} multiple />;

    case "select":
      return (
        <DataTableFacetedFilter
          column={column}
          title={title}
          options={getColumnSelectOptions(columnMeta)}
          multiple={columnMeta.multiple ?? true}
        />
      );

    case "boolean":
      return (
        <DataTableFacetedFilter
          column={column}
          title={title}
          options={[
            { label: t("true"), value: "true" },
            { label: t("false"), value: "false" },
          ]}
        />
      );

    default:
      return null;
  }
}

interface DataTableFilterInputProps<
  TData extends RowData,
> extends React.ComponentProps<"input"> {
  column: Column<DataTableFeatures, TData>;
  unit?: string;
}

function DataTableFilterInput<TData extends RowData>({
  column,
  type = "text",
  unit,
  className,
  ...props
}: DataTableFilterInputProps<TData>) {
  return (
    <Subscribe
      source={column.table.atoms.columnFilters}
      selector={() => column.getFilterValue()}
    >
      {(filterValue) => {
        const inputProps = {
          type,
          ...props,
          value: readFilterInputValue(filterValue),
          onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
            column.setFilterValue(event.target.value || undefined),
        };

        if (!unit) return <Input {...inputProps} className={className} />;

        return (
          <InputGroup className={className}>
            <InputGroupInput {...inputProps} />
            <InputGroupAddon align="inline-end">
              <InputGroupText>{unit}</InputGroupText>
            </InputGroupAddon>
          </InputGroup>
        );
      }}
    </Subscribe>
  );
}

function readFilterInputValue(value: unknown) {
  if (typeof value === "string" || typeof value === "number") {
    return String(value);
  }

  if (Array.isArray(value)) {
    return value.join(",");
  }

  return "";
}
