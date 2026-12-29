/**
 * What was closed lately, newest first — `Recently Closed…` in the command
 * palette, the list behind `Cmd+Q Cmd+Shift+T`.
 *
 * The rows arrive from main, built from the stack it keeps
 * (`model/recentlyClosed.ts`); the sheet only draws them and says which was
 * chosen, by its index, and main reopens that one exactly as the chord would
 * reopen the newest.
 */

import type { ModalShows } from "../../ipc/modals";
import { RECENTLY_CLOSED_LABEL } from "../../model/recentlyClosed";
import { searchNames } from "../../model/fuzzy";
import { useMemo } from "react";
import { Picker } from "../components/shell/Picker";

export interface RecentlyClosedProps extends ModalShows<"recently-closed"> {
  /** The index of the row chosen, or nothing when the sheet was cancelled. */
  readonly onDismiss: (chosen?: number) => void;
}

export function RecentlyClosed({ rows, onDismiss }: RecentlyClosedProps) {
  const items = useMemo(
    () =>
      rows.map((row, index) => ({
        id: String(index),
        index,
        ...row,
        names: searchNames([row.detail, row.label]),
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
      onChoose={({ row }) => {
        onDismiss(row.index);
      }}
      onCancel={() => {
        onDismiss();
      }}
    />
  );
}
