import { expect } from "vitest";
import { NoticeJournal } from "../diagnostics/notices.js";
import type { BoardNotice } from "./noticeBoard.js";
import { Notices, type NoticesPorts } from "./notices.js";

/** No page draws it, and there is no log. */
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
 * What is reported goes to `said` as it was given, not onto the board.
 * `comeForward`: called for each that is an answer (`Notices.answer`).
 */
export function noticesInto(
	said: BoardNotice[],
	comeForward?: NoticesPorts["comeForward"],
): Notices {
	return Object.assign(quietNotices(comeForward), {
		report: (notice: BoardNotice) => said.push(notice),
	});
}

/** Fails unless there is exactly one. */
export function retried(notice: BoardNotice | undefined): unknown {
	const actions = (notice?.actions ?? []).filter(
		(action) => action.label === "再試行",
	);
	expect(actions).toHaveLength(1);
	return actions[0]?.run();
}
