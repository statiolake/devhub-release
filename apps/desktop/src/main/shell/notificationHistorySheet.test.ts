/** The notification history opened (`notificationHistorySheet.ts`): its buttons are the notice's own. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { historyPress } from "../../model/notificationHistory.js";
import { quietNotices } from "./notices.testKit.js";
import { openNotificationHistory } from "./notificationHistorySheet.js";

const choose = vi.hoisted(() => vi.fn<() => Promise<number>>());
vi.mock("./shellWindow.js", () => ({
	shellWindow: () => ({
		modals: { choose },
		layoutState: () => ({ titleBar: "shown" }),
	}),
}));

const NOTHING = -1;

beforeEach(() => {
	choose.mockReset();
	choose.mockResolvedValue(NOTHING);
});

describe("the notification history", () => {
	it("runs the button pressed in it, as on the notice, and every notice is read", async () => {
		const notices = quietNotices();
		const run = vi.fn();
		notices.report({
			summary: "保存できませんでした。",
			level: "error",
			actions: [{ label: "再試行", run }],
		});
		expect(notices.board.unread()).toBe(1);
		choose.mockResolvedValueOnce(historyPress(0, 0));
		await openNotificationHistory(notices);
		expect(run).toHaveBeenCalledTimes(1);
		expect(notices.board.unread()).toBe(0);
	});
});
