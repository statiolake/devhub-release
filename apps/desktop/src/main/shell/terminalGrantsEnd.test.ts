/**
 * What is kept of a terminal ends with the terminal, whichever way it ends
 * (`PaneTerminals.forgetEnded`): the person's choices for it
 * (`docs/decisions/layout.md`, record 2) and where its shell was (record 5)
 * are kept to the terminals in the Workspaces' trees, so one that comes
 * later, or comes back under the id it had, starts from the settings'
 * default and in its Workspace's folder.
 */

import type { PageId } from "../../model/pageId.js";
import { aPageId } from "../../model/ids.testKit.js";
import { TerminalNames } from "../pane/terminalNames.js";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AppModel } from "../../model/appModel.js";
import { GrantStore } from "../../model/grantStore.js";
import type { TerminalGrant } from "../../model/grants.js";
import {
	pushPage,
	putInNewTab,
	remove,
	uncover,
} from "../../model/layoutTree.js";
import type { WorkspaceLayout } from "../../model/layoutShape.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { TerminalPlaces } from "../pane/terminalPlaces.js";
import { flushUnwrittenFiles } from "../storage/unwrittenFiles.js";
import { quietNotices } from "./notices.testKit.js";
import { PaneTerminals } from "./paneTerminals.js";

const DEFAULT: readonly TerminalGrant[] = ["read", "type"];

const folders: string[] = [];
afterEach(() => {
	flushUnwrittenFiles();
	for (const folder of folders.splice(0)) removeScratchDir(folder);
});

/**
 * A Workspace with two terminals, each in a tab, the store of their grants
 * and where each was.
 */
function world() {
	const model: AppModel = scratchModel();
	const workspace = localWorkspace("/dev/project");
	model.addWorkspace(workspace);
	const terminals = putInNewTab(
		putInNewTab(undefined, { id: aPageId("rterm0001"), of: "terminal" }, true),
		{ id: aPageId("rterm0002"), of: "terminal" },
		true,
	);
	model.setTerminalLayout(workspace.id, terminals);
	const access = new GrantStore<TerminalGrant, PageId>({
		defaults: () => DEFAULT,
	});
	const folder = makeScratchDir("terminal-places");
	folders.push(folder);
	const places = new TerminalPlaces(join(folder, "terminal-places.json"));
	expect(places.refused).toBeUndefined();
	places.seen(aPageId("rterm0001"), { cwd: "/dev/project/one" });
	places.seen(aPageId("rterm0002"), { cwd: "/dev/project/two" });
	const panes = new PaneTerminals({
		model: () => model,
		layout: () => {
			throw new Error("not asked");
		},
		names: () => new TerminalNames(() => undefined),
		places: () => places,
		access,
		notices: quietNotices(),
	});
	/** The tree is now `layout`, and the projection changed. */
	const becomes = (layout: WorkspaceLayout | undefined) => {
		model.setTerminalLayout(workspace.id, layout);
		panes.forgetEnded();
	};
	return { model, workspace, terminals, access, places, panes, becomes };
}

describe("a terminal's grants, and where it was, when the terminal ends", () => {
	it("stay while the terminal is in the tree, whatever else changes", () => {
		const { access, places, panes, terminals, becomes } = world();
		access.set(aPageId("rterm0001"), "run", true);
		access.set(aPageId("rterm0002"), "read", false);
		panes.forgetEnded();
		becomes(
			putInNewTab(
				terminals,
				{ id: aPageId("rterm0003"), of: "terminal" },
				true,
			),
		);
		expect(access.grants(aPageId("rterm0001"))).toEqual([
			"read",
			"type",
			"run",
		]);
		expect(access.grants(aPageId("rterm0002"))).toEqual(["type"]);
		expect(places.of(aPageId("rterm0001"))).toEqual({
			cwd: "/dev/project/one",
		});
		expect(places.of(aPageId("rterm0002"))).toEqual({
			cwd: "/dev/project/two",
		});
	});

	it("go when its pane leaves the tree, however it left: closed from the window or by a command, its program ended, its server lost", () => {
		const { access, places, terminals, becomes } = world();
		access.set(aPageId("rterm0001"), "run", true);
		access.set(aPageId("rterm0002"), "run", true);
		// One pane gone: every such way is the tree without it.
		becomes(remove(terminals, aPageId("rterm0001")));
		expect(access.grants(aPageId("rterm0001"))).toEqual(DEFAULT);
		expect(access.grants(aPageId("rterm0002"))).toEqual([
			"read",
			"type",
			"run",
		]);
		expect(places.of(aPageId("rterm0001"))).toBeUndefined();
		expect(places.of(aPageId("rterm0002"))).toEqual({
			cwd: "/dev/project/two",
		});
		// The last one gone: the Workspace has no tree.
		becomes(undefined);
		expect(access.grants(aPageId("rterm0002"))).toEqual(DEFAULT);
		expect(places.of(aPageId("rterm0002"))).toBeUndefined();
	});

	it("go when its Workspace closes, so a session that is still running there and comes back under its id holds the default", () => {
		const { model, workspace, terminals, access, places, panes } = world();
		access.set(aPageId("rterm0001"), "run", true);
		access.set(aPageId("rterm0002"), "read", false);
		model.closeWorkspace(
			workspace.id,
			model.workspaces.map((one) => one.id),
		);
		panes.forgetEnded();
		// Opened again: the same folder, the terminals under the ids they had.
		const again = localWorkspace("/dev/project");
		model.addWorkspace(again);
		model.setTerminalLayout(again.id, terminals);
		panes.forgetEnded();
		expect(access.grants(aPageId("rterm0001"))).toEqual(DEFAULT);
		expect(access.grants(aPageId("rterm0002"))).toEqual(DEFAULT);
		expect(places.of(aPageId("rterm0001"))).toBeUndefined();
		expect(places.of(aPageId("rterm0002"))).toBeUndefined();
	});

	it("stay while the terminal is under another page: an Editor window over it is not its end", () => {
		const { access, places, terminals, becomes } = world();
		// Narrowed: dropped, it would come back wider.
		access.set(aPageId("rterm0001"), "read", false);
		access.set(aPageId("rterm0001"), "type", false);
		const covered = pushPage(terminals, aPageId("rterm0001"), {
			id: aPageId("redit0001"),
			of: "editor",
		});
		becomes(covered);
		expect(access.grants(aPageId("rterm0001"))).toEqual([]);
		expect(places.of(aPageId("rterm0001"))).toEqual({
			cwd: "/dev/project/one",
		});
		// The window closed: the terminal shows again, as the person left it.
		becomes(
			uncover(
				pushPage(covered, aPageId("redit0001"), {
					id: aPageId("x"),
					of: "editor",
				}),
				aPageId("x"),
			),
		);
		expect(access.grants(aPageId("rterm0001"))).toEqual([]);
		// Ended under the window: gone from the tree, and from the store.
		becomes(uncover(covered, aPageId("rterm0001")));
		expect(access.grants(aPageId("rterm0001"))).toEqual(DEFAULT);
		expect(places.of(aPageId("rterm0001"))).toBeUndefined();
	});
});
