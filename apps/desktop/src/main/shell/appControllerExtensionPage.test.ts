/**
 * `show_page:<owner/repo>` of an extension the settings declare that does
 * not run (not installed, not allowed): said as that, with a button to
 * Settings ▸ Extensions, never nothing. Its methods are called on an object
 * holding only what they read: the whole controller needs Electron.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NoticeJournal } from "../diagnostics/notices.js";
import { NoticeBoard } from "./noticeBoard.js";

const opened: (string | undefined)[] = [];
vi.mock("./settingsWindow.js", async (original) => ({
	...(await original<typeof import("./settingsWindow.js")>()),
	openSettingsWindow: (section?: string) => {
		opened.push(section);
	},
}));

const { AppController } = await import("./appController.js");

interface Local {
	readonly state: string;
	readonly enabled: boolean;
	readonly version: string;
	readonly installedTag?: string;
	readonly title?: string;
	readonly problems: readonly string[];
}

function controller(local: Local | undefined, runs = false) {
	const shown: string[] = [];
	const board = new NoticeBoard({
		changed: () => undefined,
		journal: new NoticeJournal({ write: () => undefined }),
		copy: () => undefined,
	});
	const app = Object.assign(Object.create(AppController.prototype), {
		pageExtensionsValue: runs
			? [{ repository: "statiolake/review-relay", manifest: {} }]
			: [],
		extensionServiceValue: { local: () => local },
		board,
		pageShown: (_workspace: string, repository: string) => {
			shown.push(repository);
			return Promise.resolve();
		},
	}) as {
		showPage(workspace: string, repository: string): void;
	};
	return { app, board, shown };
}

beforeEach(() => {
	opened.length = 0;
});

describe("show_page of a declared extension that is not installed", () => {
	it("says so and offers Settings ▸ Extensions, which the button opens", () => {
		const { app, board, shown } = controller({
			state: "not-installed",
			enabled: true,
			version: "v0.7.0",
			problems: [],
		});
		app.showPage("w1", "statiolake/review-relay");
		expect(shown).toEqual([]);
		const said = board.toasts();
		expect(said).toHaveLength(1);
		expect(said[0]?.summary).toBe(
			"statiolake/review-relay はインストールされていません。設定 ▸ 拡張機能 でインストールして許可すると、ページが開きます。",
		);
		expect(said[0]?.actions).toEqual(["拡張機能を開く"]);
		board.act(said[0]?.id ?? -1, 0);
		expect(opened).toEqual(["Extensions"]);
		// The notice goes with the press.
		expect(board.toasts()).toEqual([]);
		expect(board.history()[0]?.actions).toEqual([]);
	});

	it("says one installed and not allowed as that, and again on each press", () => {
		const { app, board } = controller({
			state: "not-allowed",
			enabled: true,
			version: "v0.7.0",
			title: "Review",
			problems: [],
		});
		app.showPage("w1", "statiolake/review-relay");
		app.showPage("w1", "statiolake/review-relay");
		// Pressed again: said again, a toast of its own.
		const said = board.history();
		expect(said).toHaveLength(2);
		expect(said[0]?.summary).toMatch(
			/^Review v0\.7\.0 はインストール済みですが、まだ許可されていません。/u,
		);
	});

	it("shows the page of one that runs, and leaves one not declared to the page's own refusal", () => {
		const running = controller(undefined, true);
		running.app.showPage("w1", "statiolake/review-relay");
		expect(running.shown).toEqual(["statiolake/review-relay"]);
		expect(running.board.history()).toEqual([]);
		const undeclared = controller(undefined);
		undeclared.app.showPage("w1", "someone/else");
		expect(undeclared.shown).toEqual(["someone/else"]);
		expect(undeclared.board.history()).toEqual([]);
	});
});
