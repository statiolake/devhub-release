/**
 * What the person's own line, key or press on the panes ends in (`panes.ts`):
 * what is shown, what a lock refuses, where the keyboard goes. The tree and
 * the service are `pane/treeLayout.test.ts`'s and `pane/paneService.test.ts`'s.
 */

import { aPageId, aWorkspaceId } from "../../model/ids.testKit.js";
import { single } from "../../model/layoutTree.js";
import { STATE_FILES } from "../storage/recordFiles.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PANE_CALLS } from "../../ipc/panes.js";
import { LockedRefusal, NothingThereRefusal } from "../../model/layoutTree.js";
import type { PaneAnswer } from "../pane/paneCall.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { Panes, PERSON_OWN, type PanesPorts } from "./panes.js";
import { FakePanes } from "../pane/paneService.testKit.js";
import type { PaneCaller } from "../pane/paneCall.js";
import type { TreeLayout } from "../pane/treeLayout.js";
import { questionsFor } from "../questions/questions.testKit.js";
import { GrantStore } from "../../model/grantStore.js";
import type { UserIntent } from "../../model/intents.js";
import { agentIdWritten } from "../../model/ids.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { codex } from "../../model/agents.testKit.js";
import { inTurn, type Turns } from "../../model/inTurn.js";
import { askTrust } from "./trustSheet.js";
import { fakeOf } from "../../model/fake.testKit.js";

function world(inSidebar = false) {
	const said: BoardNotice[] = [];
	const tell = vi.fn();
	const placeOnSurface = vi.fn();
	const panes = new Panes(
		fakeOf<PanesPorts>("PanesPorts", {
			notices: noticesInto(said),
			keyboard: { inSidebar, placeOnSurface },
			pushes: { tell },
		}),
	);
	return { panes, said, tell, placeOnSurface };
}

const answered = (output: boolean): Promise<PaneAnswer> =>
	Promise.resolve({ message: "2 枚", output } as PaneAnswer);
const locked = () =>
	Promise.reject(new LockedRefusal("このタブはロックされています"));

describe("a line on the panes that ran", () => {
	it("shows what was asked for, and moves the keyboard nowhere", async () => {
		const { panes, said, placeOnSurface } = world(true);
		panes.run(answered(true));
		await vi.waitFor(() => expect(said).toHaveLength(1));
		expect(said[0]).toMatchObject({ summary: "2 枚", level: "info" });
		expect(placeOnSurface).not.toHaveBeenCalled();
	});

	it("says nothing of a change made, and takes the keyboard out of the Sidebar", async () => {
		const { panes, said, placeOnSurface } = world(true);
		panes.run(answered(false));
		await vi.waitFor(() => expect(placeOnSurface).toHaveBeenCalledOnce());
		expect(said).toEqual([]);
	});
});

describe("a locked tab's refusal", () => {
	it("is its mark for a key, and its words for a line typed", async () => {
		const { panes, said, tell } = world();
		panes.run(locked(), true);
		await vi.waitFor(() =>
			expect(tell).toHaveBeenCalledExactlyOnceWith(
				PANE_CALLS.onKeyRefused,
				"lock",
			),
		);
		expect(said).toEqual([]);
		panes.run(locked());
		await vi.waitFor(() => expect(said).toHaveLength(1));
		expect(said[0]).toMatchObject({
			summary: "このタブはロックされています",
			level: "info",
		});
		expect(tell).toHaveBeenCalledOnce();
	});

	it("goes on to who typed it where the words are theirs", async () => {
		const { panes, tell } = world();
		await expect(panes.lockMarked(false, locked())).rejects.toThrow(
			"ロックされています",
		);
		expect(tell).not.toHaveBeenCalled();
		await panes.lockMarked(true, locked());
		expect(tell).toHaveBeenCalledOnce();
	});
});

describe("a key with nothing there for it", () => {
	const nothing = () =>
		Promise.reject(new NothingThereRefusal("左にペーンはありません。"));

	it("is the pane's edge, no notice; typed, its words", async () => {
		const { panes, said, tell } = world();
		panes.run(nothing(), true);
		await vi.waitFor(() =>
			expect(tell).toHaveBeenCalledExactlyOnceWith(
				PANE_CALLS.onKeyRefused,
				"pane",
			),
		);
		expect(said).toEqual([]);
		panes.run(nothing());
		await vi.waitFor(() => expect(said).toHaveLength(1));
		expect(said[0]).toMatchObject({ level: "info" });
		expect(tell).toHaveBeenCalledOnce();
	});
});

describe("the browser's tabs", () => {
	it("ask nothing of a tree nobody has asked for yet", async () => {
		const { panes, said } = world();
		await panes.browserTabsChanged(
			aWorkspaceId("550e8400-e29b-41d4-a716-446655440001"),
		);
		expect(said).toEqual([]);
	});
});

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

/** The service as it is wired, over panes that are only in memory. */
function wired(
	owners?: string,
	localPtys: () => Promise<unknown> = () => Promise.resolve([]),
) {
	const dir = mkdtempSync(join(tmpdir(), "devhub-panes-"));
	dirs.push(dir);
	const model = scratchModel();
	const workspace = localWorkspace("/home/user/app");
	model.addWorkspace(workspace);
	model.setTerminalLayout(
		workspace.id,
		single({ of: "terminal", id: aPageId("r1") }),
	);
	if (owners !== undefined)
		writeFileSync(join(dir, STATE_FILES.paneOwners), owners);
	const stood: string[] = [];
	const did: UserIntent[] = [];
	const { questions } = questionsFor();
	const panes = new Panes(
		fakeOf<PanesPorts>("PanesPorts", {
			model: () => model,
			statePath: join(dir, "state.json"),
			services: { terminals: { localPtys } },
			notices: {
				sayFailure: () => () => undefined,
				fileSaid: () => undefined,
				stands: (_key: string, message: string) => stood.push(message),
			},
			workspaces: () => [
				{
					id: workspace.id,
					name: "app",
					root: workspace.root,
					machine: workspace.machine,
					scratch: false,
				},
			],
			terminalAccess: new GrantStore({ defaults: () => [] }),
			questions,
			dispatchOwn: (intent: UserIntent) => did.push(intent),
		}),
	);
	// An Agent's start may have the tree, till the person answers.
	const starts: Turns<string> = new Map();
	const tree = Object.assign(new FakePanes(), {
		busy: (id: string) => starts.has(id),
		settled: (id: string) => inTurn(starts, id, async () => undefined),
	});
	vi.spyOn(panes, "layout").mockReturnValue(
		fakeOf<TreeLayout>("TreeLayout", tree),
	);
	return {
		panes,
		service: panes.service(),
		model,
		workspace,
		tree,
		starts,
		questions,
		stood,
		did,
	};
}

describe("the service as it is wired", () => {
	/** An Agent of the Workspace's starts, and waits for the person's trust. */
	function starting() {
		const at = wired();
		const agentId = agentIdWritten("550e8400-e29b-41d4-a716-4466554400b1")!;
		at.model.addAgent(at.workspace.id, agentId, codex);
		const asked = askTrust(at.questions, {
			asker: { waits: "agent", agentId, name: "Fake" },
			items: [
				{
					kind: "unit",
					key: "folder",
					unit: {
						kind: "folder",
						machine: at.workspace.machine,
						path: at.workspace.root,
						reason: "not-a-repository",
					},
					folder: at.workspace.root,
					realFolder: at.workspace.root,
					ancestors: [],
				},
			],
		});
		void inTurn(at.starts, at.workspace.id, () => asked);
		const said: (string | undefined)[] = [];
		const command = new AbortController();
		const caller: PaneCaller = {
			actor: { kind: "person" },
			workspaceId: at.workspace.id,
		};
		const typed: PaneCaller = {
			...caller,
			asker: { gone: command.signal, held: (why) => said.push(why) },
		};
		return { ...at, said, command, caller, typed };
	}

	it("a command's line says once that an Agent's start has the panes, and is carried out after the answer", async () => {
		const { service, tree, questions, said, typed } = starting();
		const line = service.runWords("pane", ["focus", "left"], typed);
		await vi.waitFor(() => {
			expect(said).toHaveLength(1);
		});
		expect(said[0]).toContain("`pane focus` を実行する前に");
		expect(said[0]).toContain("/home/user/app を信頼するか");
		expect(said[0]).toContain("Fake");
		expect(tree.acts).toEqual([]);
		questions.answer(questions.standing()[0]!.id, { word: "trust" });
		await line;
		expect(tree.acts).toEqual(["focus %1"]);
		expect(said).toHaveLength(1);
	});

	it("nothing is done for a command that went away while it waited", async () => {
		const { service, tree, questions, said, command, typed } = starting();
		const line = service.runWords("pane", ["focus", "left"], typed);
		line.catch(() => undefined);
		await vi.waitFor(() => {
			expect(said).toHaveLength(1);
		});
		command.abort();
		await expect(line).rejects.toThrow(
			"取りやめられたため、`pane focus` を実行するのをやめました。",
		);
		questions.answer(questions.standing()[0]!.id, { word: "trust" });
		await new Promise((later) => setTimeout(later, 0));
		expect(tree.acts).toEqual([]);
	});

	it("the window's own line, with no command to tell, goes to the tree as ever", async () => {
		const { service, tree, said, caller } = starting();
		await service.runWords("pane", ["focus", "left"], caller);
		expect(tree.acts).toEqual(["focus %1"]);
		expect(said).toEqual([]);
	});
});

describe("an Agent DevHub does not have, by a word that is no id of one", () => {
	it("is refused as one that is not there, in `pane share --with`", async () => {
		const { service, workspace } = wired();
		const person: PaneCaller = { ...PERSON_OWN, workspaceId: workspace.id };
		for (const name of ["fix-login", "two words"])
			await expect(
				service.runWords("pane", ["share", "left", "--with", name], person),
			).rejects.toThrow(`エージェント ${name} はいません`);
	});

	it("may have used every terminal open, once the record of who used them does not read", () => {
		const used = (owners?: string) =>
			wired(owners).service.rights.usedByOthers(aPageId("r1"));
		expect(used()).toBe(false);
		expect(used("{")).toBe(true);
		expect(used(JSON.stringify({ version: 1, panes: { r1: 3 } }))).toBe(true);
	});

	it("may have used a terminal no tree has yet too, and nothing is said of it while it cannot be listed", async () => {
		const r9 = aPageId("r9");
		let listed: () => Promise<unknown> = () =>
			Promise.reject(new Error("no server"));
		const { panes, service, workspace } = wired("{", () => listed());
		await expect(panes.usersKnown()).rejects.toThrow("no server");
		listed = () =>
			Promise.resolve([
				{ kind: "terminal", id: r9, workspaceId: workspace.id },
			]);
		await panes.usersKnown();
		expect(service.rights.usedByOthers(r9)).toBe(true);
		// One made since is the person's.
		expect(service.rights.usedByOthers(aPageId("s1"))).toBe(false);
	});

	it("is said once, and guarded as an Agent, where a made-up DEVHUB_ORIGIN names it", async () => {
		const { service, workspace, tree, stood, did } = wired();
		const agentId = agentIdWritten("not-an-id")!;
		const caller: PaneCaller = {
			actor: { kind: "agent", agentId },
			workspaceId: workspace.id,
		};
		await service.runWords("pane", ["focus", "left"], caller);
		await service.runWords("pane", ["focus", "left"], caller);
		expect(tree.acts).toEqual(["focus %1", "focus %1"]);
		expect(stood).toEqual([
			expect.stringContaining("DevHub にないエージェント not-an-id から"),
		]);
		expect(did[0]).toMatchObject({ type: "page_touched", agentId });
	});
});
