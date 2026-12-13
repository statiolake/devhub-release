/**
 * The notification history — the toasts DevHub put up this run, newest
 * first: `通知履歴…` in the command line, `Cmd+Q M`, and the title bar's
 * bell (`model/notificationHistory.ts`).
 *
 * A popover dropped from the bell, its arrow pointing at it, however it was
 * opened (`anchor`, read off the bell where it is drawn). It is the picker
 * control all the same — the field, the arrows, Return, Escape, a click
 * outside closing it. With no bell (a window made without the title bar)
 * there is nothing to point at, and it is a sheet like every other list.
 *
 * Each row is what the person needs to find a toast they missed and nothing
 * else: what it said (the row's name), when and its second line (under it),
 * and, at its right end, what choosing it does while it still can — the
 * toast's own button ("再試行", "設定を開く"). No heading sentence: the title
 * and the rows say what the list is. The sheet says which was chosen, by its
 * index; main hands that to the page that drew the toast.
 */

import { useMemo } from "react";
import { Picker, type PickerItem } from "../components/shell/Picker";
import type {
  NotificationHistoryRowWire,
  PopoverAnchorWire,
} from "../../ipc/contract";
import { NOTIFICATION_HISTORY } from "../../model/notificationHistory";
import { searchText } from "../../model/fuzzy";

export interface NotificationHistorySheetProps {
  readonly rows: readonly NotificationHistoryRowWire[];
  /** The title bar's bell, which the popover points at; none, a sheet. */
  readonly anchor?: PopoverAnchorWire;
  /** The index of the row chosen, or nothing when the sheet was cancelled. */
  readonly onDismiss: (chosen?: number) => void;
}

export function NotificationHistorySheet({
  rows,
  anchor,
  onDismiss,
}: NotificationHistorySheetProps) {
  const items = useMemo(
    (): readonly PickerItem[] =>
      rows.map((row, index) => {
        const target = row.target;
        return {
          id: String(index),
          label: row.message,
          detail: row.detail,
          searchText: searchText([row.message, row.detail]),
          ...(target === undefined ? {} : { accessory: () => target }),
        };
      }),
    [rows],
  );

  return (
    <Picker
      title={NOTIFICATION_HISTORY}
      question={undefined}
      {...(anchor === undefined ? {} : { anchor })}
      items={items}
      emptyNoMatch="一致する通知はありません。"
      emptyNoItems="通知はありません。"
      onChoose={({ id }) => {
        onDismiss(Number(id));
      }}
      onCancel={() => {
        onDismiss();
      }}
    />
  );
}
