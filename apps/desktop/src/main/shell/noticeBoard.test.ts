/**
 * Every notice DevHub raises, and the one list of them: the rules
 * `noticeBoard.ts` states, asserted as the person meets them.
 */

import { describe, expect, it, vi } from "vitest";
import { NoticeJournal } from "../diagnostics/notices.js";
import { NOTICE_HISTORY_LIMIT, NoticeBoard } from "./noticeBoard.js";

function board() {
	const lines: string[] = [];
	const changed = vi.fn();
	let now = 1_000;
	const made = new NoticeBoard({
		changed,
		journal: new NoticeJournal({ write: (line) => lines.push(line) }),
		clock: () => now,
	});
	return {
		board: made,
		lines,
		changed,
		tick: (ms: number) => {
			now += ms;
		},
		shown: () => made.toasts().map((toast) => toast.summary),
	};
}

describe("a failure that stands (a key)", () => {
	it("is one toast while it stands, its words moving in place", () => {
		const { board: b, shown } = board();
		const first = b.report({ key: "sweep:ssh:a", summary: "a: try 1" });
		for (let round = 2; round <= 50; round += 1)
			expect(
				b.report({ key: "sweep:ssh:a", summary: `a: try ${String(round)}` }),
			).toBe(first);
		expect(shown()).toEqual(["a: try 50"]);
		expect(b.history()).toHaveLength(1);
	});

	it("is closed by resolve, and the next report under it is a new toast", () => {
		const { board: b, shown } = board();
		const first = b.report({ key: "sweep:ssh:a", summary: "a failed" });
		b.resolve("sweep:ssh:a");
		expect(shown()).toEqual([]);
		expect(b.holds("sweep:ssh:a")).toBe(false);
		const again = b.report({ key: "sweep:ssh:a", summary: "a failed" });
		expect(again).not.toBe(first);
		expect(shown()).toEqual(["a failed"]);
		expect(b.history().map((entry) => entry.open)).toEqual([true, false]);
	});

	it("stays open in the history when its toast leaves the screen, its button with it", () => {
		const { board: b } = board();
		const retried = vi.fn();
		const id = b.report({
			key: "state_not_saved",
			summary: "DevHub could not save.",
			actions: [{ label: "再試行", run: retried }],
		});
		b.hide(id, "timeout");
		expect(b.toasts()).toEqual([]);
		expect(b.history()[0]).toMatchObject({
			open: true,
			action: "再試行",
			unread: true,
		});
		b.act(id, 0);
		expect(retried).toHaveBeenCalledTimes(1);
		// Still standing: pressing its button is not its source resolving it.
		expect(b.holds("state_not_saved")).toBe(true);
	});

	it("comes back on screen by `again`, and only when it was put away", () => {
		const { board: b, shown } = board();
		const id = b.report({
			key: "tailscale-sign-in-waiting:ssh:a",
			summary: "sign in",
		});
		b.again("tailscale-sign-in-waiting:ssh:a");
		expect(shown()).toEqual(["sign in"]);
		b.hide(id, "person");
		b.report({ key: "tailscale-sign-in-waiting:ssh:a", summary: "sign in" });
		expect(shown()).toEqual([]);
		b.again("tailscale-sign-in-waiting:ssh:a");
		expect(b.toasts().map((toast) => toast.id)).toEqual([id]);
		b.again("nothing-standing");
		expect(shown()).toEqual(["sign in"]);
	});
});

describe("an event (no key)", () => {
	it("is a toast each time, closed when it leaves the screen", () => {
		const { board: b, shown } = board();
		const one = b.report({ summary: "Opening failed." });
		b.report({ summary: "Opening failed." });
		expect(shown()).toEqual(["Opening failed.", "Opening failed."]);
		b.hide(one, "timeout");
		expect(b.history().map((entry) => entry.open)).toEqual([true, false]);
	});

	it("closes once one of its buttons is pressed, and is not pressed twice", () => {
		const { board: b } = board();
		const retried = vi.fn();
		const id = b.report({
			summary: "Opening failed.",
			actions: [{ label: "再試行", run: retried }],
		});
		b.act(id, 0);
		b.act(id, 0);
		expect(retried).toHaveBeenCalledTimes(1);
		expect(b.toasts()).toEqual([]);
	});

	it("takes a button offered after it was said, while it is open", () => {
		const { board: b } = board();
		const retried = vi.fn();
		const id = b.report({ summary: "Opening failed." });
		b.offer(id, { label: "再試行", run: retried });
		expect(b.toasts()[0]?.actions).toEqual(["再試行"]);
		b.act(id, 0);
		expect(retried).toHaveBeenCalledTimes(1);
		b.offer(id, { label: "再試行", run: retried });
		expect(b.history()[0]?.action).toBeUndefined();
	});
});

describe("a button that fails", () => {
	it("says so as a notice of its own, thrown or rejected", async () => {
		const { board: b, shown } = board();
		const threw = b.report({
			summary: "one",
			actions: [
				{
					label: "やり直す",
					run: () => {
						throw new Error("thrown");
					},
				},
			],
		});
		const rejected = b.report({
			summary: "two",
			actions: [
				{ label: "再試行", run: () => Promise.reject(new Error("rejected")) },
			],
		});
		b.act(threw, 0);
		b.act(rejected, 0);
		await Promise.resolve();
		expect(shown()).toEqual([
			"「やり直す」を完了できませんでした。",
			"「再試行」を完了できませんでした。",
		]);
		expect(b.toasts().map((toast) => toast.detail)).toEqual([
			"thrown",
			"rejected",
		]);
	});
});

describe("the notification history and the bell", () => {
	it("is every notice, newest first, unread until seen or opened", () => {
		const { board: b, tick } = board();
		const first = b.report({ summary: "first" });
		tick(5);
		b.report({ key: "k", summary: "second", detail: "why" });
		expect(b.history().map((entry) => [entry.summary, entry.at])).toEqual([
			["second", 1_005],
			["first", 1_000],
		]);
		expect(b.unread()).toBe(2);
		b.seen(first);
		expect(b.unread()).toBe(1);
		b.readAll();
		expect(b.unread()).toBe(0);
	});

	it("counts one put away by the person as seen, and one the clock hid as not", () => {
		const { board: b } = board();
		const person = b.report({ summary: "put away" });
		const clock = b.report({ summary: "hid" });
		b.hide(person, "person");
		b.hide(clock, "timeout");
		expect(b.history().map((entry) => entry.unread)).toEqual([true, false]);
	});

	it("keeps the newest, and never drops one that still stands", () => {
		const { board: b } = board();
		b.report({ key: "standing", summary: "standing" });
		for (let n = 0; n < NOTICE_HISTORY_LIMIT + 20; n += 1) {
			const id = b.report({ summary: `event ${String(n)}` });
			b.hide(id, "timeout");
		}
		const history = b.history();
		expect(history).toHaveLength(NOTICE_HISTORY_LIMIT);
		expect(history.at(-1)?.summary).toBe("standing");
		expect(history[0]?.summary).toBe(
			`event ${String(NOTICE_HISTORY_LIMIT + 19)}`,
		);
	});

	it("`Cmd+Q D` puts away the newest toast on screen", () => {
		const { board: b, shown } = board();
		b.report({ key: "a", summary: "a" });
		b.report({ summary: "b" });
		b.dismissNewest();
		expect(shown()).toEqual(["a"]);
		b.dismissNewest();
		b.dismissNewest();
		expect(shown()).toEqual([]);
	});
});

describe("the journal", () => {
	it("writes each notice down once as it goes up and once as it comes down", () => {
		const { board: b, lines } = board();
		for (let round = 0; round < 10; round += 1)
			b.report({ key: "machine:ssh:a", summary: "not answering" });
		b.resolve("machine:ssh:a");
		const id = b.report({ summary: "event" });
		b.hide(id, "person");
		expect(lines.map((line) => line.split(" ").slice(2, 4).join(" "))).toEqual([
			"raise code=machine",
			"retract code=machine",
			"raise code=event",
			"retract code=event",
		]);
	});

	it("tells the page each change", () => {
		const { board: b, changed } = board();
		const id = b.report({ summary: "x" });
		b.seen(id);
		b.hide(id, "person");
		expect(changed).toHaveBeenCalledTimes(3);
	});
});
