/**
 * Every notice DevHub raises, and the one list of them: the rules
 * `noticeBoard.ts` states, asserted as the person meets them.
 */

import { describe, expect, it, vi } from "vitest";
import { NoticeJournal } from "../diagnostics/notices.js";
import { handedOut } from "../secrets/handedOut.js";
import {
	NOTICE_HISTORY_LIMIT,
	NOTICE_STACK_LIMIT,
	NoticeBoard,
	type SaidStates,
} from "./noticeBoard.js";
import { Refusal } from "../../model/refusal.js";
import { COPY_DETAIL_LABEL } from "../../model/notice.js";

function board(said?: SaidStates) {
	const lines: string[] = [];
	const changed = vi.fn();
	const copied: string[] = [];
	let now = 1_000;
	const made = new NoticeBoard({
		changed,
		journal: new NoticeJournal({ write: (line) => lines.push(line) }),
		copy: (text) => copied.push(text),
		clock: () => now,
		...(said === undefined ? {} : { said }),
	});
	return {
		board: made,
		lines,
		copied,
		changed,
		tick: (ms: number) => {
			now += ms;
		},
		shown: () => made.toasts().map((toast) => toast.summary),
	};
}

describe("the facts one source says whole (rule 11)", () => {
	const fact = (key: string, more: object = {}) => ({
		key,
		summary: `${key} が失敗しました`,
		detail: "理由",
		...more,
	});

	it("stand while they are among them, each resolved once it is not", () => {
		const { board: b, shown } = board();
		b.standing("s", [fact("a"), fact("b")]);
		b.standing("other", [fact("c")]);
		b.standing("s", [fact("b")]);
		expect(shown()).toEqual(["b が失敗しました", "c が失敗しました"]);
		b.standing("s", []);
		expect(shown()).toEqual(["c が失敗しました"]);
		b.standing("s", [fact("b")]);
		expect(shown()).toHaveLength(2);
	});

	it("are left as the person left them until their words move, whatever their buttons do", () => {
		const { board: b, shown } = board();
		b.standing("s", [fact("a")]);
		b.hide(b.toasts()[0]!.id, "person");
		b.standing("s", [fact("a")]);
		expect(shown()).toEqual([]);
		b.clear();
		b.standing("s", [
			fact("a", { actions: [{ label: "再試行", run: () => undefined }] }),
		]);
		expect(b.history()).toEqual([]);
		b.standing("s", [fact("a", { detail: "別の理由" })]);
		expect(shown()).toHaveLength(1);
	});

	it("take their buttons in place, and tell nobody of a set that is drawn as it was", () => {
		const { board: b, changed } = board();
		const first = vi.fn();
		const last = vi.fn();
		const press = (run: () => void) => [{ label: "再試行", run }];
		b.standing("s", [fact("a", { actions: press(first) })]);
		changed.mockClear();
		b.standing("s", [fact("a", { actions: press(last) })]);
		expect(changed).not.toHaveBeenCalled();
		b.act(b.toasts()[0]!.id, 0);
		expect(first).not.toHaveBeenCalled();
		expect(last).toHaveBeenCalledTimes(1);
	});
});

describe("a secret value in a notice", () => {
	it("is masked on the screen, in the history, in the journal and in what 「詳細をコピー」 copies", () => {
		const value = "value-of-the-notice-test";
		handedOut.add(value);
		const { board: b, lines, copied } = board();
		const run = vi.fn();
		const id = b.report({
			key: `op:${value}`,
			summary: `${value} を読めません`,
			detail: `理由: ${value}`,
			technical: `op read ${value}`,
			actions: [{ label: "再試行", run }],
		});
		const toast = b.toasts()[0];
		expect(JSON.stringify([toast, b.history()])).not.toContain(value);
		const copy = (toast?.actions ?? []).findIndex((one) => one.copies === true);
		b.act(id, copy);
		expect(copied.join()).not.toContain(value);
		expect(lines.join().replaceAll(`op:${value}`, "")).not.toContain(value);
		b.conditions("vault", [{ key: "locked", summary: `${value} は施錠中` }]);
		expect(JSON.stringify(b.toasts())).not.toContain(value);
		b.conditions("vault", []);
		// The key is no word of it: what raised it takes it down by it.
		b.resolve(`op:${value}`);
		expect(b.toasts()).toEqual([]);
	});
});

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
		expect(b.history()).toHaveLength(2);
		expect(b.holds("sweep:ssh:a")).toBe(true);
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
			actions: [{ label: "再試行" }],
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
		// By its id, an event too: until it was acted on.
		const event = b.report({
			summary: "failed",
			actions: [{ label: "再試行", run: () => undefined }],
		});
		b.hide(event, "timeout");
		b.again(event);
		expect(b.toasts().map((toast) => toast.id)).toContain(event);
		b.act(event, 0);
		b.again(event);
		expect(b.toasts().map((toast) => toast.id)).not.toContain(event);
		expect(shown()).toEqual(["sign in"]);
	});
});

describe("an event (no key)", () => {
	it("is a toast each time, and keeps its button in the history after it left the screen", () => {
		const { board: b, shown } = board();
		const retried = vi.fn();
		const one = b.report({
			summary: "Opening failed.",
			actions: [{ label: "再試行", run: retried }],
		});
		b.report({ summary: "Opening failed." });
		expect(shown()).toEqual(["Opening failed.", "Opening failed."]);
		b.hide(one, "timeout");
		expect(shown()).toEqual(["Opening failed."]);
		expect(b.history().map((entry) => entry.actions)).toEqual([
			[],
			[{ label: "再試行" }],
		]);
		// Answered from the history: the same button, run once.
		b.act(one, 0);
		b.act(one, 0);
		expect(retried).toHaveBeenCalledTimes(1);
		expect(b.history().map((entry) => entry.actions)).toEqual([[], []]);
	});

	it("said again as it is on screen is that notice, not a second one", () => {
		const { board: b, shown } = board();
		const refused = { summary: "Locked.", detail: "Unlock it first." };
		const id = b.report(refused);
		expect(b.toasts()[0]).not.toHaveProperty("again");
		expect(b.report({ ...refused })).toBe(id);
		expect(b.report({ ...refused })).toBe(id);
		expect(shown()).toEqual(["Locked."]);
		expect(b.toasts()[0]?.again).toBe(2);
		expect(b.history()).toHaveLength(1);
		// Off the screen it is over: the next is a notice of its own.
		b.hide(id, "timeout");
		expect(b.report(refused)).not.toBe(id);
		expect(shown()).toEqual(["Locked."]);
	});

	it("in the same words with another retry is another failure: neither button is lost", () => {
		const { board: b, shown } = board();
		const retry = (run: () => void) => ({
			summary: "Opening failed.",
			actions: [{ label: "再試行", run }],
		});
		b.report(retry(vi.fn()));
		b.report(retry(vi.fn()));
		expect(shown()).toEqual(["Opening failed.", "Opening failed."]);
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
		expect(b.toasts()[0]?.actions).toEqual([{ label: "再試行" }]);
		b.act(id, 0);
		expect(retried).toHaveBeenCalledTimes(1);
		b.offer(id, { label: "再試行", run: retried });
		expect(b.history()[0]?.actions).toEqual([]);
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
			"やり直すを実行できませんでした。",
			"再試行を実行できませんでした。",
		]);
		// The exception's words are not the sentence: they are copied.
		expect(b.toasts().map((toast) => toast.detail)).toEqual([
			undefined,
			undefined,
		]);
		expect(b.toasts().map((toast) => toast.actions)).toEqual([
			[{ label: COPY_DETAIL_LABEL, copies: true }],
			[{ label: COPY_DETAIL_LABEL, copies: true }],
		]);
	});

	it("says why an action was refused, in the refusal's words for the person", () => {
		const { board: b } = board();
		const id = b.report({
			summary: "one",
			actions: [
				{
					label: "取り消す",
					run: () => {
						throw new Refusal("w1 has moved on", "もう取り消せません。");
					},
				},
			],
		});
		b.act(id, 0);
		expect(b.toasts()).toMatchObject([
			{
				summary: "取り消すを実行できませんでした。",
				detail: "もう取り消せません。",
				actions: [],
			},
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

	it("opened, takes what was on screen off it: the history shows the same notice with the same buttons", () => {
		const { board: b, shown } = board();
		const retried = vi.fn();
		const id = b.report({
			summary: "failed",
			actions: [{ label: "再試行", run: retried }],
		});
		b.readAll();
		expect(shown()).toEqual([]);
		expect(b.history()[0]).toMatchObject({
			summary: "failed",
			actions: [{ label: "再試行" }],
		});
		b.act(id, 0);
		expect(retried).toHaveBeenCalledTimes(1);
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

	it("`Cmd+Q Shift+D` puts away the newest toast on screen", () => {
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
			b.report({
				key: "machine:ssh:a",
				kind: "machine",
				summary: "not answering",
			});
		b.resolve("machine:ssh:a");
		const id = b.report({ summary: "event" });
		// Put away, it is still in the history; it comes down when cleared.
		b.hide(id, "person");
		b.clear();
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

describe("an info notice (an answer asked for, a result not on screen)", () => {
	it("is kept as an error is: off the screen it is in the history, and unseen it counts on the bell", () => {
		const { board: b, shown } = board();
		const id = b.report({ summary: "全 120 行", level: "info" });
		expect(shown()).toEqual(["全 120 行"]);
		expect(b.unread()).toBe(1);
		b.hide(id, "timeout");
		expect(shown()).toEqual([]);
		expect(b.history().map((entry) => [entry.summary, entry.level])).toEqual([
			["全 120 行", "info"],
		]);
		expect(b.unread()).toBe(1);
	});

	it("takes the place of the one-line info on screen: answers do not pile up", () => {
		const { board: b, shown } = board();
		b.report({ summary: "保存できませんでした。" });
		b.report({ summary: "全 120 行", level: "info" });
		b.report({ summary: "全 80 行", level: "info" });
		expect(shown()).toEqual(["保存できませんでした。", "全 80 行"]);
		expect(b.history().map((entry) => entry.summary)).toEqual([
			"全 80 行",
			"全 120 行",
			"保存できませんでした。",
		]);
	});

	it("with a detail or a button is a notice of its own, not replaced by an answer", () => {
		const { board: b, shown } = board();
		b.report({
			summary: "a.txt は既にあります。",
			level: "info",
			actions: [{ label: "上書き", run: () => undefined }],
		});
		b.report({ summary: "全 80 行", level: "info" });
		expect(shown()).toEqual(["a.txt は既にあります。", "全 80 行"]);
	});

	it("is journaled without its detail, which may be the person's own words", () => {
		const { board: b, lines } = board();
		b.report({ summary: "削除しました。", level: "info", detail: "my words" });
		expect(b.toasts()[0]?.detail).toBe("my words");
		expect(lines.join("\n")).toContain("削除しました。");
		expect(lines.join("\n")).not.toContain("my words");
	});

	it("in one line offers no copy of the program's words: they are journaled only", () => {
		const { board: b, lines } = board();
		b.report({ summary: "今は使えません。", level: "info", technical: "raw" });
		expect(b.toasts()[0]?.actions).toEqual([]);
		expect(lines.join("\n")).toContain("raw");
	});
});

describe("how long a notice is on screen (the board's, never the raiser's)", () => {
	it("an error leaves by the notice time as an info does; only one bound to a condition stays", () => {
		const { board: b } = board();
		b.report({ summary: "failed" });
		b.report({ summary: "an answer", level: "info" });
		expect(b.toasts().map((toast) => [toast.level, toast.bound])).toEqual([
			["error", false],
			["info", false],
		]);
		b.clear();
		b.conditions("build", [
			{ key: "build", level: "info", summary: "building…" },
		]);
		expect(b.toasts().at(-1)).toMatchObject({ level: "info", bound: true });
	});

	it("one bound to a condition is on screen exactly while it holds, and never in the history", () => {
		const { board: b, shown } = board();
		b.conditions("build", [
			{ key: "build", level: "info", summary: "building…" },
		]);
		expect(shown()).toEqual(["building…"]);
		// Neither the clock nor the history puts it away.
		const [toast] = b.toasts();
		b.hide(toast?.id ?? -1, "timeout");
		b.readAll();
		expect(shown()).toEqual(["building…"]);
		expect(b.history()).toEqual([]);
		expect(b.unread()).toBe(0);
		// Said again, it is the same notice, its words in place.
		b.conditions("build", [
			{ key: "build", level: "info", summary: "building 2…" },
		]);
		expect(b.toasts().map((one) => [one.id, one.summary])).toEqual([
			[toast?.id, "building 2…"],
		]);
		// Another source's set leaves it as it is.
		b.conditions("other", []);
		expect(shown()).toEqual(["building 2…"]);
		b.conditions("build", []);
		expect(shown()).toEqual([]);
		expect(b.history()).toEqual([]);
	});

	it("one put away by the person stays away while its condition holds, and is a new notice when it holds again", () => {
		const { board: b, shown } = board();
		b.conditions("build", [
			{ key: "build", level: "info", summary: "building…" },
		]);
		b.dismissNewest();
		expect(shown()).toEqual([]);
		b.conditions("build", [
			{ key: "build", level: "info", summary: "building 2…" },
		]);
		expect(shown()).toEqual([]);
		b.conditions("build", []);
		b.conditions("build", [
			{ key: "build", level: "info", summary: "building…" },
		]);
		expect(shown()).toEqual(["building…"]);
		expect(b.history()).toEqual([]);
	});

	it("one whose subject is in view holds, undrawn, and is the same notice drawn again when it is not", () => {
		const { board: b, shown } = board();
		b.conditions("browser", [
			{ key: "b", level: "info", summary: "operated", inView: true },
		]);
		expect(shown()).toEqual([]);
		b.conditions("browser", [{ key: "b", level: "info", summary: "operated" }]);
		const [toast] = b.toasts();
		expect(shown()).toEqual(["operated"]);
		b.conditions("browser", [
			{ key: "b", level: "info", summary: "operated", inView: true },
		]);
		expect(shown()).toEqual([]);
		b.conditions("browser", [{ key: "b", level: "info", summary: "operated" }]);
		expect(b.toasts().map((one) => one.id)).toEqual([toast?.id]);
		// Put away, it stays away across the view's comings and goings.
		b.hide(toast?.id ?? -1, "person");
		b.conditions("browser", [
			{ key: "b", level: "info", summary: "operated", inView: true },
		]);
		b.conditions("browser", [{ key: "b", level: "info", summary: "operated" }]);
		expect(shown()).toEqual([]);
	});

	it("never shows more than the stack's limit: the oldest goes to the history, unread", () => {
		const { board: b, shown } = board();
		b.conditions("build", [
			{ key: "build", level: "info", summary: "building…" },
		]);
		for (let n = 1; n <= NOTICE_STACK_LIMIT + 1; n += 1)
			b.report({ summary: `failure ${String(n)}` });
		// One bound to a condition is not what makes room: it holds.
		expect(shown()).toEqual(["building…", "failure 3", "failure 4"]);
		expect(b.history().map((entry) => [entry.summary, entry.unread])).toEqual([
			["failure 4", true],
			["failure 3", true],
			["failure 2", true],
			["failure 1", true],
		]);
	});
});

describe("the history is the notice again: the same words, the same buttons", () => {
	it("lists what the notice had, and its buttons are pressed there as on the notice", () => {
		const { board: b } = board();
		const opened = vi.fn();
		const retried = vi.fn();
		const id = b.report({
			key: "settings",
			summary: "設定を読み込めませんでした。",
			detail: "ファイルを直すと、読み直します。",
			actions: [
				{ label: "設定を開く", run: opened },
				{ label: "再試行", run: retried },
			],
		});
		const drawn = b.toasts()[0];
		b.hide(id, "timeout");
		expect(b.history()[0]).toMatchObject({
			level: "error",
			summary: drawn?.summary,
			detail: drawn?.detail,
			actions: drawn?.actions,
		});
		b.act(id, 1);
		expect(retried).toHaveBeenCalledTimes(1);
		expect(opened).not.toHaveBeenCalled();
		// The fact no longer holds: its words stay, its buttons go.
		b.resolve("settings");
		expect(b.history()[0]).toMatchObject({
			summary: "設定を読み込めませんでした。",
			actions: [],
		});
	});

	it("clear all empties it, leaving what is on screen; a fact cleared is said anew", () => {
		const { board: b, shown } = board();
		const gone = b.report({ key: "standing", summary: "standing" });
		b.hide(gone, "person");
		b.hide(b.report({ summary: "event" }), "timeout");
		b.report({ summary: "on screen" });
		b.clear();
		expect(b.history().map((entry) => entry.summary)).toEqual(["on screen"]);
		expect(b.holds("standing")).toBe(false);
		const again = b.report({ key: "standing", summary: "standing" });
		expect(again).not.toBe(gone);
		expect(shown()).toEqual(["on screen", "standing"]);
	});
});

describe("the program's own words (technical)", () => {
	it("are never drawn: they are journaled, and copied whole by the first button", () => {
		const { board: b, lines, copied } = board();
		const retried = vi.fn();
		const id = b.report({
			summary: "ページを表示できませんでした。",
			detail: "もう一度試してください。",
			technical: "TypeError: x is undefined",
			actions: [{ label: "再試行", run: retried }],
		});
		expect(b.toasts()[0]).toMatchObject({
			summary: "ページを表示できませんでした。",
			detail: "もう一度試してください。",
			// The notice's own answer is the last button.
			actions: [
				{ label: COPY_DETAIL_LABEL, copies: true },
				{ label: "再試行" },
			],
		});
		expect(JSON.stringify(b.toasts())).not.toContain("TypeError");
		expect(lines[0]).toContain("TypeError: x is undefined");
		b.act(id, 0);
		expect(copied).toEqual([
			"ページを表示できませんでした。\nもう一度試してください。\nTypeError: x is undefined",
		]);
		// Copying did not answer it: its own button is still there.
		expect(b.toasts()[0]?.actions).toEqual([
			{ label: COPY_DETAIL_LABEL, copies: true },
			{ label: "再試行" },
		]);
		b.act(id, 1);
		expect(retried).toHaveBeenCalledTimes(1);
	});
});

describe("a notice with an input", () => {
	it("hands what was typed to the button pressed, and keeps it nowhere", () => {
		const { board: b, lines } = board();
		const taken: unknown[] = [];
		b.conditions("ask", [
			{
				key: "ask:1",
				summary: "build.example.com のパスワード",
				input: { action: 1, label: "パスワード", remember: "覚える" },
				actions: [
					{ label: "やめる", run: (typed) => taken.push(["no", typed]) },
					{ label: "送る", run: (typed) => taken.push(["yes", typed]) },
				],
			},
		]);
		const [toast] = b.toasts();
		expect(toast?.input).toEqual({
			action: 1,
			label: "パスワード",
			remember: "覚える",
		});
		// The other button takes nothing typed.
		b.act(toast!.id, 0, { text: "typed-for-tests", remember: true });
		b.act(toast!.id, 1, { text: "typed-for-tests", remember: true });
		expect(taken).toEqual([
			["no", undefined],
			["yes", { text: "typed-for-tests", remember: true }],
		]);
		// Not in what is drawn, the history or the journal.
		expect(JSON.stringify(b.toasts())).not.toContain("typed-for-tests");
		expect(JSON.stringify(b.history())).not.toContain("typed-for-tests");
		expect(lines.join("\n")).not.toContain("typed-for-tests");
	});

	it("hands nothing typed to a notice that has no input", () => {
		const { board: b } = board();
		const taken: unknown[] = [];
		const id = b.report({
			summary: "saved",
			level: "info",
			actions: [{ label: "開く", run: (typed) => taken.push(typed) }],
		});
		b.act(id, 0, { text: "typed-for-tests", remember: false });
		expect(taken).toEqual([undefined]);
	});
});

describe("a standing note (`once`)", () => {
	const note = (state: string, summary = "読んでいません") => ({
		key: "unread",
		level: "info" as const,
		summary,
		once: state,
	});

	it("is on screen once for each state of its cause, and in the history all along", () => {
		const { board: b, shown } = board();
		const id = b.report(note("a"));
		expect(shown()).toEqual(["読んでいません"]);
		b.hide(id, "timeout");
		b.report(note("a"));
		expect(shown()).toEqual([]);
		expect(b.history()).toHaveLength(1);
		b.report(note("b", "もう 1 件"));
		expect(shown()).toEqual(["もう 1 件"]);
		expect(b.history()).toHaveLength(1);
	});

	it("said before a restart is in the history, read, and not on screen", () => {
		const said = new Map<string, string>();
		const states: SaidStates = {
			holds: (key, state) => said.get(key) === state,
			keep: (key, state) => void said.set(key, state),
			drop: (key) => void said.delete(key),
		};
		board(states).board.report(note("a"));
		const { board: after, shown } = board(states);
		after.report(note("a"));
		expect(shown()).toEqual([]);
		expect(after.unread()).toBe(0);
		expect(after.history()).toHaveLength(1);
	});

	it("is said again once its cause ended and came back, not once it was only taken down", () => {
		const { board: b, shown } = board();
		b.report(note("a"));
		b.withdraw("unread");
		expect(shown()).toEqual([]);
		b.report(note("a"));
		expect(shown()).toEqual([]);
		b.resolve("unread");
		b.report(note("a"));
		expect(shown()).toEqual(["読んでいません"]);
	});

	it("is not said again after a failure under its key, when its state is the one it was", () => {
		const { board: b, shown } = board();
		b.report(note("a"));
		const id = b.report({ key: "unread", summary: "壊れています" });
		b.hide(id, "person");
		b.report(note("a"));
		expect(shown()).toEqual([]);
		expect(b.history()[0]?.summary).toBe("読んでいません");
	});

	it("is put away by the button that leaves it, and stays in the history", () => {
		const { board: b, shown } = board();
		const id = b.report({
			...note("a"),
			actions: [{ label: "今はしない", run: () => undefined, leaves: true }],
		});
		b.act(id, 0);
		expect(shown()).toEqual([]);
		expect(b.history()).toHaveLength(1);
		expect(b.holds("unread")).toBe(true);
	});
});
