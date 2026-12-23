/**
 * An extension the settings declare that does not run (not installed, not
 * allowed), asked for by its page (`show_page:<owner/repo>`) or by its row on
 * the command line: said as that, with a button to Settings ▸ Extensions,
 * never nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunningExtensions } from "../extensions/running.js";
import type { ExtensionHosts } from "../extensionHosts/hosts.js";
import type { ExtensionService } from "../extensions/service.js";
import type { CommandLinePorts } from "./commandLine.js";
import { quietNotices } from "./notices.testKit.js";
import type { PagesShownPorts } from "./pagesShown.js";
import { workspaceId } from "../../model/ids.js";
import { settingsPath } from "../../model/menuPath.js";
import { fakeOf } from "../../model/fake.testKit.js";

const opened: (string | undefined)[] = [];
vi.mock("./settingsWindow.js", async (original) => ({
	...(await original<typeof import("./settingsWindow.js")>()),
	openSettingsWindow: (section?: string) => {
		opened.push(section);
	},
}));

const { CommandLine } = await import("./commandLine.js");
const { EnabledExtensions } = await import("./enabledExtensions.js");
const { PagesShown } = await import("./pagesShown.js");

const W1 = workspaceId("550e8400-e29b-41d4-a716-446655440001");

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
	const notices = quietNotices();
	const extensions = new EnabledExtensions({
		notices,
		hosts: () =>
			fakeOf<ExtensionHosts>("ExtensionHosts", {
				reconfigure: () => undefined,
			}),
		rulesChanged: () => Promise.resolve(),
		publishEditorSettings: () => undefined,
		follow: () => undefined,
		installed: () => ({
			service: fakeOf<ExtensionService>("ExtensionService", {
				local: () => local,
				awaiting: () => 0,
			}),
			running: fakeOf<RunningExtensions>("RunningExtensions", {
				config: () => ({
					extensions: [
						{
							repository: "alice/review-relay",
							manifest: { page: { title: "Review" } },
						},
					],
				}),
			}),
		}),
	});
	if (runs) extensions.changed();
	const line = new CommandLine(
		fakeOf<CommandLinePorts>("CommandLinePorts", {
			extensions,
			notices,
		}),
	);
	const pages = new PagesShown(
		fakeOf<PagesShownPorts>("PagesShownPorts", {
			extensions,
			notices,
		}),
	);
	vi.spyOn(pages, "pageShown").mockImplementation((_workspace, repository) => {
		shown.push(repository);
		return Promise.resolve();
	});
	return { line, pages, board: notices.board, shown };
}

beforeEach(() => {
	opened.length = 0;
});

describe("show_page of a declared extension that is not installed", () => {
	it("says so and offers Settings ▸ Extensions, which the button opens", () => {
		const { pages, board, shown } = controller({
			repository: "alice/review-relay",
			state: "not-installed",
			enabled: true,
			version: "v0.7.0",
			problems: [],
		});
		pages.showPage(W1, "alice/review-relay");
		expect(shown).toEqual([]);
		const said = board.toasts();
		expect(said).toHaveLength(1);
		expect(said[0]?.summary).toBe(
			`alice/review-relay v0.7.0 はインストールされていません。${settingsPath("Extensions")} でインストールして許可すると使えます。`,
		);
		expect(said[0]?.actions).toEqual([{ label: "拡張機能を開く" }]);
		board.act(said[0]?.id ?? -1, 0);
		expect(opened).toEqual(["Extensions"]);
		// The notice goes with the press.
		expect(board.toasts()).toEqual([]);
		expect(board.history()[0]?.actions).toEqual([]);
	});

	it("says one installed and not allowed as that, and again on each press", () => {
		const { pages, board } = controller({
			repository: "alice/review-relay",
			state: "not-allowed",
			enabled: true,
			version: "v0.7.0",
			title: "Review",
			problems: [],
		});
		pages.showPage(W1, "alice/review-relay");
		pages.showPage(W1, "alice/review-relay");
		// Pressed again: said again, a toast of its own.
		const said = board.history();
		expect(said).toHaveLength(2);
		expect(said[0]?.summary).toMatch(
			/^Review v0\.7\.0 はインストール済みですが、まだ許可されていません。/u,
		);
	});

	it("shows the page of one that runs, and leaves one not declared to the page's own refusal", () => {
		const running = controller(undefined, true);
		running.pages.showPage(W1, "alice/review-relay");
		expect(running.shown).toEqual(["alice/review-relay"]);
		expect(running.board.history()).toEqual([]);
		const undeclared = controller(undefined);
		undeclared.pages.showPage(W1, "someone/else");
		expect(undeclared.shown).toEqual(["someone/else"]);
		expect(undeclared.board.history()).toEqual([]);
	});
});

describe("the command line's entry of a declared extension that does not run", () => {
	it("says why with the way to Settings ▸ Extensions when run, wherever no Workspace is", async () => {
		const { commandLineEntries } = await import(
			"../../model/commandLineEntries.js"
		);
		const { line, board } = controller({
			repository: "alice/review-relay",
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
					repository: "alice/review-relay",
					reason:
						"Review Relay v0.11.0 はインストール済みですが、まだ許可されていません",
				},
			],
		});
		const answer = await line.run(
			{
				entries,
				workspaceId: undefined,
				taskId: undefined,
				agentId: undefined,
			},
			"extension_info:alice/review-relay",
		);
		expect(answer).toBeUndefined();
		const said = board.toasts();
		expect(said).toHaveLength(1);
		expect(said[0]?.summary).toBe(
			`Review Relay v0.11.0 はインストール済みですが、まだ許可されていません。${settingsPath("Extensions")} でインストールして許可すると使えます。`,
		);
		board.act(said[0]?.id ?? -1, 0);
		expect(opened).toEqual(["Extensions"]);
	});
});
