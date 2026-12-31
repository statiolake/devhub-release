import type { ModalShows } from "../../ipc/modals";
import { RECENTLY_CLOSED_LABEL } from "../../model/recentlyClosed";
import { searchNames } from "../../model/fuzzy";
import { useMemo } from "react";
import { Picker } from "../components/shell/Picker";

export interface RecentlyClosedProps extends ModalShows<"recently-closed"> {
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
      preview={{ kind: "none" }}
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
