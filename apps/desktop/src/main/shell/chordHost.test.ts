/**
 * What a command does (`chordHost.ts`), where a row is more than one call:
 * what is asked before it, what is said of its failure, and what a command is
 * resolved by. Which command a key is `chords.test.ts`'s, how one is run
 * `keyboardInput.test.ts`'s; a family of commands is tested with the class
 * whose `commandActs` they are.
 */

import { anAgentId } from "../../model/ids.testKit.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import { browserWith } from "../../model/browserChrome.testKit.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { AgentProfile } from "../../model/agentProfile.js";
import {
	agentId,
	agentProfileId,
	workspaceId as idOf,
} from "../../model/ids.js";
import { scratchModel, wireOf } from "../../model/workspaces.testKit.js";
import type { ChordHostParts } from "./chordHost.js";
import { servicesWith } from "./lateServices.testKit.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";

const window = vi.hoisted(() => ({
	modals: { isAsking: vi.fn(() => false), openModal: vi.fn() },
}));
vi.mock("./shellWindow.js", async (original) => ({
	...(await original<typeof import("./shellWindow.js")>()),
	shellWindow: () => window,
}));

const { chordHost } = await import("./chordHost.js");

const AGENT = anAgentId("550e8400-e29b-41d4-a716-4466554400a0");
/** Scratch alone, and selected. */
const SNAPSHOT = wireOf(scratchModel());
const W = SNAPSHOT.scratchWorkspaceId;
/** The same with an Agent in it, on screen. */
const ON_AGENT = (() => {
	const model = scratchModel();
	addRunningAgent(
		model,
		idOf(model.snapshot().scratchWorkspaceId),
		agentId(AGENT),
		AgentProfile.create(agentProfileId("codex"), "Codex", "codex", "codex"),
	);
	return {
		...wireOf(model),
		selection: { context: { kind: "agent" as const, agentId: AGENT } },
	};
})();
const BROWSER = browserWith();

/** The host over parts that write down what is asked of them, in order. */
function world(
	given: { readonly orchestrator?: object } = {},
	standing: AppSnapshotWire = SNAPSHOT,
) {
	const did: string[] = [];
	const said: BoardNotice[] = [];
	const log =
		(name: string) =>
		(...args: unknown[]) => {
			did.push([name, ...args.map((one) => JSON.stringify(one))].join(" "));
		};
	const keyboard = {
		commandActs: {},
		inSidebar: false,
		placeOnSurface: log("placeOnSurface"),
		noteInteraction: log("noteInteraction"),
	};
	const editors = { openInBrowser: vi.fn(log("openInBrowser")) };
	const rows = { commandActs: {} };
	const host = chordHost(
		fakeOf<ChordHostParts>("ChordHostParts", {
			keyboard,
			panes: rows,
			pagesShown: rows,
			appCommands: rows,
			secrets: rows,
			containers: rows,
			failureAnswers: rows,
			projection: { snapshot: () => standing },
			saved: { current: { recently_closed: [{}, {}] } },
			browsers: {
				chrome: (id: string) => (id === W ? BROWSER : undefined),
			},
			editors,
			operations: { dispatchOwn: log("dispatchOwn") },
			windowLook: { publishAppearance: log("publishAppearance") },
			closeQuestions: {
				closeAgent: log("closeAgent"),
				closeWorkspaceOrWorktree: log("closeWorkspaceOrWorktree"),
			},
			recentlyClosed: {
				reopenClosed: async () => {
					log("reopenClosed")();
				},
			},
			services: servicesWith(given),
			notices: noticesInto(said),
		}),
	);
	return { host, did, said, keyboard, editors };
}

beforeEach(() => {
	window.modals.isAsking.mockReturnValue(false);
});

describe("what a command is resolved by", () => {
	it("is the page's snapshot, with the browser's page and what can be reopened", () => {
		expect(world().host.snapshot()).toMatchObject({
			recentlyClosed: 2,
			browser: BROWSER,
			keysInPanes: true,
		});
	});

	it("says the keys are in the panes only while they are not in the Sidebar, with an Agent on screen too", () => {
		const { host, keyboard } = world({}, ON_AGENT);
		expect(host.snapshot()).toMatchObject({ keysInPanes: true });
		keyboard.inSidebar = true;
		expect(host.snapshot()).not.toHaveProperty("keysInPanes");
	});
});

describe("a place somebody did something in", () => {
	it("enters the history, and the Sidebar is none", () => {
		const { host, did } = world();
		host.interacted({ region: "sidebar" });
		expect(did).toEqual([]);
		host.interacted({ region: "terminal" });
		expect(did).toEqual(["noteInteraction"]);
	});
});

describe("the text's zoom", () => {
	it("is declined while a question is up", () => {
		window.modals.isAsking.mockReturnValue(true);
		const { host, did } = world();
		expect(host.terminalZoom("in")).toBe(false);
		expect(did).toEqual([]);
	});

	it("is a change of the model, then told with the appearance", () => {
		const { host, did } = world();
		expect(host.terminalZoom("in")).toBe(true);
		expect(did).toEqual([
			'dispatchOwn {"type":"terminal_zoom","direction":"in"}',
			"publishAppearance",
		]);
	});
});

describe("a command that opens a picker", () => {
	it("opens it, with nothing asked of the document", () => {
		const { host } = world();
		void host.add_workspace({ kind: "add_workspace" });
		void host.open_tab_picker({ kind: "open_tab_picker" });
		expect(window.modals.openModal.mock.calls).toEqual([
			[{ kind: "workspace-picker" }],
			[{ kind: "tab-picker" }],
		]);
	});
});

describe("a close by a command", () => {
	it("takes the keyboard out of the Sidebar first", async () => {
		const { host, did } = world();
		host["close-agent"]({ kind: "close-agent", agentId: AGENT });
		host["close-workspace"]({ kind: "close-workspace", workspaceId: W });
		await host.reopen_closed({ kind: "reopen_closed" });
		expect(did).toEqual([
			"placeOnSurface",
			`closeAgent "${AGENT}"`,
			"placeOnSurface",
			`closeWorkspaceOrWorktree "${W}"`,
			"placeOnSurface",
			"reopenClosed",
		]);
	});
});

describe("a command that fails", () => {
	it("is said where it is refused at once", () => {
		const { host, said } = world({
			orchestrator: {
				escalations: {
					recheck: () => {
						throw new Error("not running");
					},
				},
			},
		});
		void host.orchestrator_recheck({ kind: "orchestrator_recheck" });
		expect(said).toHaveLength(1);
		host.reportFailure(new Error("no log"));
		expect(said).toHaveLength(2);
	});

	it("offers the Editor's file to the browser again", () => {
		const { host, said, editors } = world();
		editors.openInBrowser.mockImplementationOnce(() => {
			throw new Error("no file");
		});
		void host["open-editor-file-in-browser"]({
			kind: "open-editor-file-in-browser",
			workspaceId: W,
			where: "builtin",
		});
		expect(said).toHaveLength(1);
		expect(said[0]?.actions).toHaveLength(1);
	});
});
