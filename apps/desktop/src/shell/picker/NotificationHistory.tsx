/**
 * The notification history — every notice DevHub raised this run, newest
 * first: `通知履歴…` in the command line, `Cmd+Q M`, and the title bar's
 * bell (`model/notificationHistory.ts`).
 *
 * The bell's float (`docs/design-language.md`, "Notice and notice
 * history"): under the bell, read off where it is drawn (`anchor`); with no
 * bell (a window made without the title bar) it hangs where every sheet
 * does. It is the place to see a missed notice again and to act on it
 * again, no more and no less: a heading row with "clear all", then each
 * notice as it was — the same parts the notice on screen draws
 * (`NoticeParts`), its buttons pressable, its time where the close was.
 *
 * Not a picker: its entries have buttons, so it is not a list of rows to
 * choose from. Tab goes through the buttons, Escape or a press outside
 * closes it. The float says which button was pressed (`historyPress`);
 * main does the rest. "Clear all" runs its command
 * (`clear_notification_history`) and puts the float away.
 */

import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useFloatHost } from "../components/shell/floatHost";
import { useInitialFocus } from "./initialFocus";
import { NoticeParts } from "../toasts/NoticeParts";
import type {
  NotificationHistoryRowWire,
  PopoverAnchorWire,
} from "../../ipc/contract";
import {
  historyPress,
  NOTIFICATION_HISTORY,
  NOTIFICATION_HISTORY_CLEAR,
} from "../../model/notificationHistory";
import { useKeysOffPanes } from "../window/keysOffPanes";
import { runCommandLine } from "../window/runCommandLine";

export interface NotificationHistoryProps {
  readonly rows: readonly NotificationHistoryRowWire[];
  /** The title bar's bell, which the float hangs from; none, a sheet. */
  readonly anchor?: PopoverAnchorWire;
  /**
   * What was pressed: `historyPress(row, action)` for a notice's button,
   * or nothing when it was closed (its "clear all" too, which runs its
   * command first).
   */
  readonly onDismiss: (pressed?: number) => void;
  /** The button just pressed that left its entry as it was: it says so. */
  readonly confirmed?: { readonly row: number; readonly action: number };
}

export function NotificationHistory({
  rows,
  anchor,
  onDismiss,
  confirmed,
}: NotificationHistoryProps) {
  const host = useFloatHost();
  useKeysOffPanes(anchor === undefined);
  const float = useInitialFocus<HTMLElement>();
  const popover = anchor === undefined ? "" : " is-popover";

  return createPortal(
    <div
      className={`picker-layer mac${popover}`}
      role="presentation"
      // Where the bell is, for the stylesheet to lay the float by
      // (`.picker.is-popover` in `macos.css`): its middle and its foot.
      style={
        anchor === undefined
          ? undefined
          : ({
              "--anchor-x": `${String(anchor.x + anchor.width / 2)}px`,
              "--anchor-bottom": `${String(anchor.y + anchor.height)}px`,
            } as CSSProperties)
      }
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onDismiss();
      }}
    >
      <section
        ref={float}
        className={`picker notice-history${popover}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="notice-history-title"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onDismiss();
          }
        }}
      >
        <div className="notice-history-heading">
          <h1 id="notice-history-title" className="notice-history-title">
            {NOTIFICATION_HISTORY}
          </h1>
          {rows.length === 0 ? null : (
            <button
              type="button"
              className="mac-button"
              data-kind="quiet"
              onClick={() => {
                runCommandLine("clear_notification_history");
                onDismiss();
              }}
            >
              {NOTIFICATION_HISTORY_CLEAR}
            </button>
          )}
        </div>
        {rows.length === 0 ? (
          <p className="notice-history-none">通知はありません。</p>
        ) : (
          <ul className="notice-history-entries">
            {rows.map((row, index) => (
              <li
                // The history is a snapshot: an entry's place is its identity.
                key={index}
                className="notice notice-history-entry"
                data-level={row.level}
                data-unread={row.unread ? "" : undefined}
              >
                <NoticeParts
                  notice={{
                    summary: row.message,
                    ...(row.detail === undefined ? {} : { detail: row.detail }),
                    level: row.level,
                    actions: row.actions,
                  }}
                  end={<span className="notice-history-when">{row.when}</span>}
                  {...(confirmed?.row === index
                    ? { done: confirmed.action }
                    : {})}
                  onAct={(action) => {
                    onDismiss(historyPress(index, action));
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>,
    host,
  );
}
