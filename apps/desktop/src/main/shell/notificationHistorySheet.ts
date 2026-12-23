/** The notification history on screen: opened, and what is pressed in it. */

import { historyPressed } from "../../model/notificationHistory.js";
import type { Notices } from "./notices.js";
import { shellWindow } from "./shellWindow.js";

/**
 * `Notification History…`, `Cmd+Q M` and the title bar's bell: every
 * notice this run, newest first (`noticeBoard.ts`), every one seen as
 * the list goes up. Choosing one puts that notice back on screen, with
 * its words and its buttons; "clear all" empties the list
 * (`model/notificationHistory.ts`).
 */
export async function openNotificationHistory(
	notices: Notices,
	confirmed?: {
		readonly id: number;
		readonly action: number;
	},
): Promise<void> {
	const entries = notices.board.history();
	const confirmedRow =
		confirmed === undefined
			? -1
			: entries.findIndex((one) => one.id === confirmed.id);
	notices.board.readAll();
	const chosen = await shellWindow().modals.choose({
		kind: "notification-history",
		rows: entries,
		...(shellWindow().layoutState().titleBar === "shown"
			? { atBell: true as const }
			: {}),
		...(confirmed === undefined || confirmedRow < 0
			? {}
			: { confirmed: { row: confirmedRow, action: confirmed.action } }),
	});
	// A button of an entry, pressed in the history as on the notice.
	const pressed = historyPressed(chosen);
	const entry = pressed === undefined ? undefined : entries[pressed.row];
	if (pressed === undefined || entry === undefined) return;
	// A button that leaves its entry as it was (詳細をコピー) leaves the
	// history up too, saying it was done where it was pressed.
	if (notices.board.act(entry.id, pressed.action) === "kept")
		await openNotificationHistory(notices, {
			id: entry.id,
			action: pressed.action,
		});
}
