/**
 * What main says to the person (`notices.ts`): how a failure becomes a
 * notice, what reaches the page and when the bell's count is asked for
 * again. The board's own rules are `noticeBoard.test.ts`'s, and what is said
 * once the pages are closed is `appControllerQuit.test.ts`'s.
 */

import { unreadFile } from "../storage/fileSaid.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RPC_ERRORS, RpcError } from "../../ipc/extensionHost.js";
import { errorWireAt, NamedFailure, withDetail } from "../../model/failure.js";
import { NoticeJournal } from "../diagnostics/notices.js";
import {
	commandFailure,
	noticeOf,
	Notices,
	settingsFileUnread,
	settingsLeftOut,
	type NoticesPorts,
} from "./notices.js";
import { openSettingsWindow } from "./settingsWindow.js";
import { handedOut } from "../secrets/handedOut.js";
import { quietNotices } from "./notices.testKit.js";
import { Refusal } from "../../model/refusal.js";
import { heardOf } from "../pageStates.testKit.js";
import { NOTICE_CALLS } from "../../ipc/notices.js";

vi.mock("./settingsWindow.js", () => ({ openSettingsWindow: vi.fn() }));

/** `Notices`, and what it asked its ports for. */
function heard() {
	const unreadChanged = vi.fn<() => void>();
	const comeForward = vi.fn<NoticesPorts["comeForward"]>();
	const notices = new Notices({
		journal: new NoticeJournal({ write: () => undefined }),
		unreadChanged,
		comeForward,
	});
	const told = heardOf(NOTICE_CALLS.onNotices, () => notices.board.toasts());
	return { notices, told, unreadChanged, comeForward };
}

/** The microtask what changed is sent in. */
const turn = () => Promise.resolve();

afterEach(() => {
	vi.restoreAllMocks();
});

describe("the entries of the settings file DevHub does not use", () => {
	const unknown = { code: "unknown_key", path: ["general", "colour"] } as const;

	it("are the first by its key and how many others, in words no longer for more, and the way to where they are listed", () => {
		const notice = settingsLeftOut("settings_refused", [
			unknown,
			{
				code: "retired_key",
				path: ["browser", "mode"],
				hint: "long. ".repeat(99),
			},
			{ code: "unknown_key", path: ["nonsense"] },
		]);
		expect(notice).toMatchObject({
			key: "settings_refused",
			level: "info",
			summary: "settings.toml の general.colour ほか 2 件を使っていません。",
			detail: "ほかの設定は使っています。",
		});
		expect(notice.actions?.map(({ label }) => label)).toEqual([
			"設定の「詳細」を開く",
		]);
		void notice.actions?.[0]?.run();
		expect(openSettingsWindow).toHaveBeenCalledExactlyOnceWith("Advanced");
	});

	it("are told apart from a whole file by an old name, which is named with what to do", () => {
		expect(
			settingsFileUnread("/home/user/.config/devhub/settings.local.toml"),
		).toMatchObject({
			level: "info",
			summary: "settings.local.toml を読んでいません。",
			detail: expect.stringMatching(
				/^\/home\/user\/.*settings\.toml に書き移して、このファイルは削除/u,
			) as string,
		});
	});

	it("are an error where one is a value DevHub cannot read", () => {
		expect(
			settingsLeftOut("settings_refused", [
				unknown,
				{ code: "invalid_type", path: ["terminal", "agent_access"] },
			]).level,
		).toBe("error");
	});
});

describe("what changed on the board", () => {
	it("is one send to the page a turn, with the notices as they are then", async () => {
		const { notices, told } = heard();
		notices.report({ key: "sweep:a", summary: "a: try 1" });
		notices.report({ key: "sweep:a", summary: "a: try 2" });
		expect(told()).toEqual([[]]);
		await turn();
		expect(
			told().map((toasts) => toasts.map((toast) => toast.summary)),
		).toEqual([[], ["a: try 2"]]);
	});

	it("asks for the bell's count again only when the count moved", async () => {
		const { notices, told, unreadChanged } = heard();
		notices.report({ key: "sweep:a", summary: "a: try 1" });
		await turn();
		expect(told()).toHaveLength(2);
		expect(unreadChanged).toHaveBeenCalledTimes(1);
		notices.report({ key: "sweep:a", summary: "a: try 2" });
		await turn();
		expect(told()).toHaveLength(3);
		expect(unreadChanged).toHaveBeenCalledTimes(1);
	});
});

describe("what the person's own act came to", () => {
	it("is said as any notice, and brings the window forward; nothing else said does", async () => {
		const { notices, told, comeForward } = heard();
		notices.report({ summary: "a sweep failed" });
		expect(comeForward).not.toHaveBeenCalled();
		notices.answer({ summary: "installed" });
		expect(comeForward).toHaveBeenCalledTimes(1);
		await turn();
		expect(
			told()
				.at(-1)
				?.map((toast) => toast.summary),
		).toContain("installed");
	});
});

describe("a command of the person's that did not run", () => {
	const failed = (reported: boolean) =>
		new NamedFailure({
			...withDetail(errorWireAt("operation_failed"), "使えません。"),
			...(reported ? { reported } : {}),
		});
	const toasts = (notices: Notices) =>
		notices.board.toasts().map((toast) => toast.detail);

	it("is drawn once: here, or not again where main drew it already", () => {
		const { notices, comeForward } = heard();
		notices.answerFailure(failed(false), "コマンドの実行");
		expect(toasts(notices)).toEqual(["使えません。"]);

		const drawn = failed(true);
		notices.drew(drawn, notices.report(noticeOf(drawn.wire)));
		notices.answerFailure(drawn, "コマンドの実行");
		// In the words of the one that is up: that one, said again.
		expect(toasts(notices)).toHaveLength(1);
		const { id } = notices.board.history()[0]!;
		notices.board.hide(id, "timeout");
		comeForward.mock.lastCall![0]!.open!();
		expect(toasts(notices)).toHaveLength(1);
	});

	it("tells a person in another app of one drawn at its subject", () => {
		const { notices, comeForward } = heard();
		notices.answerFailure(failed(true), "コマンドの実行");
		expect(toasts(notices)).toEqual([]);
		expect(comeForward.mock.lastCall![0]!.body).toContain("使えません。");
	});
});

describe("what the person's own act came to while they are in another app", () => {
	it("is told of a failure, in the notice's words, and the press puts it back on screen; not of what came about", () => {
		const { notices, comeForward } = heard();
		notices.answer({ summary: "取り込みました。", level: "info" });
		expect(comeForward).toHaveBeenLastCalledWith(undefined);

		notices.answer({
			summary: "開けませんでした。",
			detail: "もう一度実行してください。",
		});
		const away = comeForward.mock.lastCall![0]!;
		expect(away.body).toBe("開けませんでした。\nもう一度実行してください。");
		const onScreen = () => notices.board.toasts().map((toast) => toast.summary);
		const { id } = notices.board
			.history()
			.find((one) => one.summary === "開けませんでした。")!;
		// Its time ran out before the person was back.
		notices.board.hide(id, "timeout");
		expect(onScreen()).not.toContain("開けませんでした。");
		away.open!();
		expect(onScreen()).toContain("開けませんでした。");
	});

	it("is told masked, as the notice is", () => {
		const { notices, comeForward } = heard();
		const secret = "handed-out-value-0001";
		handedOut.add(secret);
		notices.answer({ summary: "失敗しました。", detail: `値: ${secret}` });
		expect(comeForward.mock.lastCall![0]!.body).not.toContain(secret);
	});
});

describe("a condition another module says in its own words", () => {
	it("stands as the sentence given until the module says none", () => {
		const notices = quietNotices();
		const said = { summary: "ssh を使えません。" };
		notices.stands("ssh", "exit 255", said);
		expect(notices.board.holds("ssh")).toBe(true);
		expect(notices.board.toasts().map((toast) => toast.summary)).toEqual([
			"ssh を使えません。",
		]);
		notices.stands("ssh", undefined, said);
		expect(notices.board.holds("ssh")).toBe(false);
	});
});

describe("a file of DevHub's own that did not read", () => {
	it("is said in the words made for it, its reason first", () => {
		const notices = quietNotices();
		const said = unreadFile(
			"/data/unsent.json",
			"JSON として読めません",
			"/data/unsent.json.corrupt",
			"下書きは空から始めます",
		);
		notices.fileSaid(said);
		expect(notices.board.toasts()).toMatchObject([
			{
				summary:
					"DevHub の記録 unsent.json を読めませんでした（JSON として読めません）。",
				detail:
					"元のファイルは /data/unsent.json.corrupt に移し、下書きは空から始めます。DevHub はこのまま使えます。",
			},
		]);
	});

	it("says nothing when it read", () => {
		const notices = quietNotices();
		notices.fileSaid(undefined);
		expect(notices.board.history()).toEqual([]);
	});
});

describe("a command that did not run", () => {
	it("is refused in the sentence of who refused it, the broker's too", () => {
		const refusal = new RpcError({
			code: RPC_ERRORS.refused,
			message: "その名前のコマンドはありません。",
		});
		for (const refused of [refusal, new Refusal(refusal.message)])
			expect(commandFailure(refused, "コマンドの実行")).toEqual({
				level: "info",
				summary: "コマンドの実行はできません。",
				detail: "その名前のコマンドはありません。",
				actions: [],
			});
	});

	it("offers 「再試行」 for what may go another time, and none under a refusal", () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const offered = (failure: unknown) =>
			commandFailure(failure, "コマンド", { retry: vi.fn() }).actions?.map(
				(one) => one.label,
			);
		expect(offered(new Refusal("ありません。"))).toEqual([]);
		expect(offered(new Error("EPIPE"))).toEqual(["再試行"]);
	});

	it("keeps the program's words out of the sentence otherwise", () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		expect(commandFailure(new Error("EPIPE"), "コマンド")).toMatchObject({
			summary: "コマンドに失敗しました。",
			technical: "EPIPE",
		});
	});
});

describe("the operation that failed", () => {
	it("is the last button, after what else can be done", () => {
		const retry = vi.fn();
		const said = noticeOf(errorWireAt("persistence_degraded"), {
			key: "k",
			actions: [{ label: "開く", run: () => undefined }],
			retry,
		});
		expect(said.key).toBe("k");
		expect(said.actions?.slice(-2).map((action) => action.label)).toEqual([
			"開く",
			"再試行",
		]);
		void said.actions?.at(-1)?.run();
		expect(retry).toHaveBeenCalledTimes(1);
	});
});
