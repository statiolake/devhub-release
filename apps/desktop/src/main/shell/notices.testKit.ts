import { NoticeJournal } from "../diagnostics/notices.js";
import type { BoardNotice } from "./noticeBoard.js";
import { Notices, type NoticesPorts } from "./notices.js";

/** `Notices` with a board of its own, drawn on no page and with no log. */
export function quietNotices(
	comeForward: NoticesPorts["comeForward"] = () => undefined,
): Notices {
	return new Notices({
		journal: new NoticeJournal({ write: () => undefined }),
		unreadChanged: () => undefined,
		comeForward,
	});
}

/**
 * The same, but what is reported goes to `said` as it was given, not onto the
 * board. `comeForward`: called for each that is an answer (`Notices.answer`).
 */
export function noticesInto(
	said: BoardNotice[],
	comeForward?: NoticesPorts["comeForward"],
): Notices {
	return Object.assign(quietNotices(comeForward), {
		report: (notice: BoardNotice) => said.push(notice),
	});
}
