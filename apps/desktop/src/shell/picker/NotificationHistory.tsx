/**
 * The notification history (`open_notification_history`, and the title bar's
 * bell), as `docs/design-language.md` has it ("Notice and notice history").
 */

import type { ModalShows } from "../../ipc/modals";
import { Panel } from "../components/shell/Panel";
import { NoticeParts } from "../toasts/NoticeParts";
import type { LayoutRect } from "../../model/geometry";
import {
  historyPress,
  NOTIFICATION_HISTORY,
  NOTIFICATION_HISTORY_CLEAR,
} from "../../model/notificationHistory";
import { agoWords } from "../../model/clockTime";
import { runCommandLine } from "../window/runCommandLine";
import { noticeLevelOf } from "../../model/notice";

export interface NotificationHistoryProps
  extends Omit<ModalShows<"notification-history">, "atBell"> {
  /** The title bar's bell, which the float hangs from; none, a sheet. */
  readonly anchor?: LayoutRect;
  /**
   * What was pressed: `historyPress(row, action)` for a notice's button,
   * or nothing when it was closed (its "clear all" too, which runs its
   * command first).
   */
  readonly onDismiss: (pressed?: number) => void;
}

export function NotificationHistory({
  rows,
  anchor,
  onDismiss,
  confirmed,
}: NotificationHistoryProps) {
  return (
    <Panel
      name={{ labelledBy: "notice-history-title" }}
      className="notice-history"
      anchor={anchor}
      onClose={onDismiss}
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
              data-level={noticeLevelOf(row)}
              data-unread={row.unread ? "" : undefined}
            >
              <NoticeParts
                notice={row}
                end={
                  <span className="notice-history-when">
                    {agoWords(Date.now() - row.at)}
                  </span>
                }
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
    </Panel>
  );
}
