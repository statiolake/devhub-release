/**
 * The notification history — every OS notification DevHub sent, newest
 * first: `Notification History…` in the command palette and `Cmd+Q Shift+B`,
 * and the title bar's bell.
 *
 * A popover dropped from the bell, its arrow pointing at it, however it was
 * opened: main hands over where the bell is (`anchor`). It is the picker
 * control all the same — the field, the arrows, Return, Escape, a click
 * outside closing it. With no bell (a window made without the title bar)
 * there is nothing to point at, and it is a sheet like every other list.
 *
 * The rows arrive from main, built from the history it keeps
 * (`model/notificationHistory.ts`); the sheet only draws them — a "New" on
 * each the person had not seen, and plainly why what one was about cannot be
 * shown now — and says which was chosen, by its index. Main then goes where
 * the notification's click went, through its `devhub:` link; a row whose
 * target is gone is still chosen, and main says why it cannot go there.
 */

import { useMemo } from "react";
import { Picker, type PickerItem } from "../components/shell/Picker";
import type {
  NotificationHistoryRowWire,
  PopoverAnchorWire,
} from "../../ipc/contract";
import { NOTIFICATION_HISTORY } from "../../model/notificationHistory";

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
        const detail =
          row.gone === undefined ? row.detail : `${row.detail} — ${row.gone}`;
        return {
          id: String(index),
          label: row.title,
          detail,
          searchText: `${row.title} ${row.detail}`,
          ...(row.unread ? { accessory: () => "New" } : {}),
        };
      }),
    [rows],
  );

  return (
    <Picker
      title={NOTIFICATION_HISTORY}
      question="What DevHub notified you of, newest first. Choose one to go to what it was about."
      {...(anchor === undefined ? {} : { anchor })}
      items={items}
      emptyNoMatch="No notification matches that."
      emptyNoItems="DevHub has not sent any notification yet."
      onChoose={({ id }) => {
        onDismiss(Number(id));
      }}
      onCancel={() => {
        onDismiss();
      }}
    />
  );
}
