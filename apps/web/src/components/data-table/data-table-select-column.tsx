"use client";

import {
  type CellContext,
  type ColumnDef,
  type HeaderContext,
  type RowData,
  Subscribe,
} from "@tanstack/react-table";
import { useTranslations } from "next-intl";

import type { DataTableFeatures } from "@/lib/data-table-features";

import { Checkbox } from "@/components/ui/checkbox";

interface GetDataTableSelectColumnOptions<TData extends RowData> extends Omit<
  Partial<ColumnDef<DataTableFeatures, TData>>,
  "id" | "header" | "cell"
> {
  /**
   * Names the row for screen readers, e.g. the account's name, so the checkbox reads
   * "Select Lan" rather than one "Select row" repeated down the table.
   */
  rowLabel?: (row: TData) => string;
}

/** Widens the checkbox's hit area past its box without moving the layout. */
const HITBOX_CLASS_NAME = "select-none after:-inset-2";

export function getDataTableSelectColumn<TData extends RowData>({
  size = 40,
  enableHiding = false,
  enableSorting = false,
  rowLabel,
  ...props
}: GetDataTableSelectColumnOptions<TData> = {}): ColumnDef<
  DataTableFeatures,
  TData
> {
  return {
    id: "select",
    header: ({ table }) => <DataTableSelectHeader table={table} />,
    cell: ({ row }) => <DataTableSelectCell row={row} rowLabel={rowLabel} />,
    size,
    enableHiding,
    enableSorting,
    ...props,
  };
}

function DataTableSelectHeader<TData extends RowData>({
  table,
}: Pick<HeaderContext<DataTableFeatures, TData>, "table">) {
  const t = useTranslations("table.select");
  return (
    // Paging, sorting and filtering change the page's rows too, not just selection.
    <Subscribe
      source={table.store}
      selector={() => ({
        checked: table.getIsAllPageRowsSelected(),
        indeterminate:
          table.getIsSomePageRowsSelected() &&
          !table.getIsAllPageRowsSelected(),
      })}
    >
      {({ checked, indeterminate }) => (
        <Checkbox
          aria-label={t("all")}
          className={HITBOX_CLASS_NAME}
          checked={checked}
          indeterminate={indeterminate}
          onCheckedChange={(value) => table.toggleAllPageRowsSelected(value)}
        />
      )}
    </Subscribe>
  );
}

interface DataTableSelectCellProps<TData extends RowData> extends Pick<
  CellContext<DataTableFeatures, TData>,
  "row"
> {
  rowLabel?: (row: TData) => string;
}

function DataTableSelectCell<TData extends RowData>({
  row,
  rowLabel,
}: DataTableSelectCellProps<TData>) {
  const t = useTranslations("table.select");
  const name = rowLabel?.(row.original);
  return (
    <Subscribe
      source={row.table.atoms.rowSelection}
      selector={(selection) => selection[row.id] === true}
    >
      {(isSelected) => (
        <Checkbox
          aria-label={name ? t("rowNamed", { name }) : t("row")}
          className={HITBOX_CLASS_NAME}
          checked={isSelected}
          onClick={(event) => {
            // Ticking a row selects it; it must not also open the row.
            event.stopPropagation();
            if (row.table.options.enableRowRangeSelection !== true) {
              row.toggleSelected(!isSelected);
              return;
            }

            if (event.shiftKey) event.preventDefault();

            row.getToggleSelectedHandler()({
              target: { checked: !isSelected },
              shiftKey: event.shiftKey,
              nativeEvent: event.nativeEvent,
            });
          }}
        />
      )}
    </Subscribe>
  );
}
