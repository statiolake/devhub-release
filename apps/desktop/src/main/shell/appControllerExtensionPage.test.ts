/**
 * `show_page:<owner/repo>` of an extension the settings declare that does
 * not run (not installed, not allowed): said as that, with a button to
 * Settings ▸ Extensions, never nothing. Its methods are called on an object
 * holding only what they read: the whole controller needs Electron.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NoticeJournal } from "../diagnostics/notices.js";
import { NoticeBoard } from "./noticeBoard.js";
import { settingsPath } from "../../model/menuPath.js";

const opened: (string | undefined)[] = [];
vi.mock("./settingsWindow.js", async (original) => ({
	...(await original<typeof import("./settingsWindow.js")>()),
	openSettingsWindow: (section?: string) => {
		opened.push(section);
	},
}));

const { AppController } = await import("./appController.js");

interface Local {
	readonly repository: string;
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
			repository: "statiolake/review-relay",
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
			`statiolake/review-relay v0.7.0 はインストールされていません。${settingsPath("拡張機能")} でインストールして許可すると使えます。`,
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
			repository: "statiolake/review-relay",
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

describe("the command line's entry of a declared extension that does not run", () => {
	it("says why with the way to Settings ▸ Extensions when run, wherever no Workspace is", async () => {
		const { commandLineEntries } = await import(
			"../../model/commandLineEntries.js"
		);
		const { app, board } = controller({
			repository: "statiolake/review-relay",
			state: "not-allowed",
			enabled: true,
			version: "v0.11.0",
			title: "Review Relay",
			problems: [],
		});
		const entries = commandLineEntries({
			bindings: [],
			available: () => false,
			notRunning: [
				{
					repository: "statiolake/review-relay",
					why: "Review Relay v0.11.0 はインストール済みですが、まだ許可されていません",
				},
			],
		});
		const answer = await (
			app as unknown as {
				runCommandLineText(
					host: unknown,
					now: { entries: typeof entries },
					line: string,
				): Promise<unknown>;
			}
		).runCommandLineText(
			{},
			{ entries },
			"extension_info:statiolake/review-relay",
		);
		expect(answer).toBeUndefined();
		const said = board.toasts();
		expect(said).toHaveLength(1);
		expect(said[0]?.summary).toBe(
			`Review Relay v0.11.0 はインストール済みですが、まだ許可されていません。${settingsPath("拡張機能")} でインストールして許可すると使えます。`,
		);
		board.act(said[0]?.id ?? -1, 0);
		expect(opened).toEqual(["Extensions"]);
	});
});

describe("the Workspaces an extension is told of", () => {
	it("are every open one, Scratch and the Orchestrator's included: a page opened in Scratch can ask about its Workspace", () => {
		const workspace = (id: string, closing = false) => ({
			id,
			location: { kind: "local", path: `/work/${id}` },
			close: { kind: closing ? "running" : "idle" },
		});
		const app = Object.assign(Object.create(AppController.prototype), {
			coordinator: {
				model: {
					scratchWorkspaceId: "scratch",
					orchestratorWorkspaceId: "orchestrator",
					workspaces: [
						workspace("scratch"),
						workspace("orchestrator"),
						workspace("alpha"),
						workspace("leaving", true),
					],
				},
			},
			workspaceLabels: () => new Map([["scratch", "Scratch"]]),
		}) as { extensionWorkspaces(): readonly { id: string; label: string }[] };
		expect(app.extensionWorkspaces().map((one) => [one.id, one.label])).toEqual(
			[
				["scratch", "Scratch"],
				["orchestrator", "orchestrator"],
				["alpha", "alpha"],
			],
		);
	});
});
