import {
	laidOut,
	newPage,
	NO_PAGES,
	openPage,
	pagesEnded,
	type WorkspacePages,
} from "../../model/workspacePages.js";
import {
	aNewPane,
	laidWith,
	pageOfPane,
	ptyOfPane,
} from "../../model/layout.testKit.js";
import { type PtyId } from "../../model/ids.js";
import { aPaneId } from "../../model/ids.testKit.js";
import { TerminalNames } from "../pane/terminalNames.js";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AppModel } from "../../model/appModel.js";
import { GrantStore } from "../../model/grantStore.js";
import type { TerminalGrant } from "../../model/grants.js";
import {
	putInNewTab,
	remove,
	uncover,
	single,
} from "../../model/layoutTree.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { TerminalPlaces } from "../pane/terminalPlaces.js";
import { flushUnwrittenFiles } from "../storage/unwrittenFiles.js";
import { quietNotices } from "./notices.testKit.js";
import { PaneTerminals } from "./paneTerminals.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const ONE = ptyOfPane("one");
const TWO = ptyOfPane("two");

const DEFAULT: readonly TerminalGrant[] = ["read", "type"];

afterEach(() => {
	flushUnwrittenFiles();
});

function world() {
	const model: AppModel = scratchModel();
	const workspace = localWorkspace("/dev/project");
	model.addWorkspace(workspace);
	const terminals = laidWith(
		putInNewTab(single(aNewPane("one")), aNewPane("two"), true),
	);
	model.setPages(workspace.id, terminals);
	const access = new GrantStore<TerminalGrant, PtyId>({
		defaults: () => DEFAULT,
	});
	const folder = makeTempDir("terminal-places-");
	const places = new TerminalPlaces(join(folder, "terminal-places.json"));
	expect(places.refused).toBeUndefined();
	places.seen(ONE, { cwd: "/dev/project/one" });
	places.seen(TWO, { cwd: "/dev/project/two" });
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
	const becomes = (pages: WorkspacePages) => {
		model.setPages(workspace.id, pages);
		panes.forgetEnded();
	};
	return { model, workspace, terminals, access, places, panes, becomes };
}

describe("a terminal's grants, and where it was, when the terminal ends", () => {
	it("stay while the terminal is in the tree, whatever else changes", () => {
		const { access, places, panes, terminals, becomes } = world();
		access.set(ONE, "run", true);
		access.set(TWO, "read", false);
		panes.forgetEnded();
		becomes(
			openPage(
				terminals,
				newPage({ kind: "terminal", ptyId: ptyOfPane("three") }),
				{ kind: "tab", focus: true },
			).now,
		);
		expect(access.grants(ONE)).toEqual(["read", "type", "run"]);
		expect(access.grants(TWO)).toEqual(["type"]);
		expect(places.of(ONE)).toEqual({
			cwd: "/dev/project/one",
		});
		expect(places.of(TWO)).toEqual({
			cwd: "/dev/project/two",
		});
	});

	it("go when its pane leaves the tree, however it left: closed from the window or by a command, its program ended, its server lost", () => {
		const { access, places, terminals, becomes } = world();
		access.set(ONE, "run", true);
		access.set(TWO, "run", true);
		becomes(laidOut(terminals, remove(terminals.layout!, aPaneId("one"))));
		expect(access.grants(ONE)).toEqual(DEFAULT);
		expect(access.grants(TWO)).toEqual(["read", "type", "run"]);
		expect(places.of(ONE)).toBeUndefined();
		expect(places.of(TWO)).toEqual({
			cwd: "/dev/project/two",
		});
		becomes(NO_PAGES);
		expect(access.grants(TWO)).toEqual(DEFAULT);
		expect(places.of(TWO)).toBeUndefined();
	});

	it("go when its Workspace closes, so a session that is still running there and comes back under its id holds the default", () => {
		const { model, workspace, terminals, access, places, panes } = world();
		access.set(ONE, "run", true);
		access.set(TWO, "read", false);
		model.closeWorkspace(
			workspace.id,
			model.workspaces.map((one) => one.id),
		);
		panes.forgetEnded();
		const again = localWorkspace("/dev/project");
		model.addWorkspace(again);
		model.setPages(again.id, terminals);
		panes.forgetEnded();
		expect(access.grants(ONE)).toEqual(DEFAULT);
		expect(access.grants(TWO)).toEqual(DEFAULT);
		expect(places.of(ONE)).toBeUndefined();
		expect(places.of(TWO)).toBeUndefined();
	});

	it("stay while the terminal is under another page: an Editor window over it is not its end", () => {
		const { access, places, terminals, becomes } = world();
		access.set(ONE, "read", false);
		access.set(ONE, "type", false);
		const underAnEditor = (pages: WorkspacePages) =>
			openPage(pages, newPage({ kind: "editor" }), {
				kind: "over",
				paneId: aPaneId("one"),
			}).now;
		const covered = underAnEditor(terminals);
		becomes(covered);
		expect(access.grants(ONE)).toEqual([]);
		expect(places.of(ONE)).toEqual({
			cwd: "/dev/project/one",
		});
		const twice = underAnEditor(covered);
		becomes(laidOut(twice, uncover(twice.layout!, aPaneId("one"))));
		expect(access.grants(ONE)).toEqual([]);
		becomes(pagesEnded(covered, new Set([pageOfPane("one")])));
		expect(access.grants(ONE)).toEqual(DEFAULT);
		expect(places.of(ONE)).toBeUndefined();
	});
});
