/**
 * What was closed lately, newest first — `Recently Closed…` in the command
 * palette, the list behind `Cmd+Q Shift+T`.
 *
 * The rows arrive from main, built from the stack it keeps
 * (`model/recentlyClosed.ts`); the sheet only draws them and says which was
 * chosen, by its index, and main reopens that one exactly as the chord would
 * reopen the newest.
 */

import { RECENTLY_CLOSED_LABEL } from "../../model/recentlyClosed";
import { useMemo } from "react";
import { Picker, type PickerItem } from "../components/shell/Picker";
import type { RecentlyClosedRowWire } from "../../ipc/modals";

export interface RecentlyClosedProps {
  readonly rows: readonly RecentlyClosedRowWire[];
  /** The index of the row chosen, or nothing when the sheet was cancelled. */
  readonly onDismiss: (chosen?: number) => void;
}

export function RecentlyClosed({ rows, onDismiss }: RecentlyClosedProps) {
  const items = useMemo(
    (): readonly PickerItem[] =>
      rows.map((row, index) => ({
        id: String(index),
        label: row.title,
        detail: row.detail,
        searchText: row.title,
      })),
    [rows],
  );

  return (
    <Picker
      preview="none"
      title={RECENTLY_CLOSED_LABEL}
      question={undefined}
      items={items}
      emptyNoMatch="一致する閉じた項目はありません。"
      emptyNoItems="閉じた項目はありません。"
      onChoose={({ id }) => {
        onDismiss(Number(id));
      }}
      onCancel={() => {
        onDismiss();
      }}
    />
  );
}
