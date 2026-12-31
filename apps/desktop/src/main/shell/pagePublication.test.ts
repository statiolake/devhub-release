/**
 * Which Workspaces' pages live is `livePages.test.ts`'s; where a page is drawn,
 * `model/windowLayout.test.ts`'s.
 */

import { newPage, openPage, pagesById } from "../../model/workspacePages.js";
import { aNewPane, laidWith, pageOfPane } from "../../model/layout.testKit.js";
import {
	anAgentId,
	aPageId,
	aPaneId,
	aWorkspaceId,
	aTabId,
	aSplitId,
} from "../../model/ids.testKit.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import { defaultConfig } from "../../model/config.js";
import { Workspace } from "../../model/workspace.js";
import { workspaceLocation } from "../../model/location.js";
import { single } from "../../model/layoutTree.js";
import type { LayoutTab } from "../../model/layoutShape.js";
import type { LayoutState, WorkspaceTree } from "../../model/windowLayout.js";
import {
	drawn,
	localWorkspace,
	scratchModel,
	wireOf,
} from "../../model/workspaces.testKit.js";
import type { BrowserHost } from "../browser/browserHost.js";
import type { EditorHost } from "../editorHost/editorHost.js";
import type { PtyHostClient } from "../ptyHost/client.js";
import { machineStreamKey } from "../terminal/machineWatch.js";
import { LIVE_WORKSPACES } from "./livePages.js";
import { quietNotices } from "./notices.testKit.js";
import { EDITOR_AHEAD_MS, PagePublication } from "./pagePublication.js";
import type { ShellWindow } from "./shellWindow.js";
import { fakeOf } from "../../model/fake.testKit.js";

/** Over a model with `count` Workspaces, each with an Editor in its tree. */
function world(count = 1) {
	const model = scratchModel();
	const workspaces = Array.from({ length: count }, (_, index) => {
		const workspace = localWorkspace(`/home/user/app-${String(index + 1)}`);
		model.addWorkspace(workspace);
		const pane = `editor${String(index + 1)}`;
		model.setPages(
			workspace.id,
			laidWith(single(aNewPane(pane)), {
				[pageOfPane(pane)]: { kind: "editor" },
			}),
		);
		return workspace;
	});
	/** What the window was last told. */
	const held = {
		state: undefined as LayoutState | undefined,
		trees: [] as readonly WorkspaceTree[],
		editors: [] as readonly string[],
		hosts: [] as readonly string[],
	};
	const window = {
		window: { isDestroyed: () => facts.gone },
		setLayoutState: (state: LayoutState) => {
			held.state = state;
		},
		syncTrees: (trees: readonly WorkspaceTree[]) => {
			held.trees = trees;
		},
		syncEditorViews: (ids: readonly string[]) => {
			held.editors = ids;
		},
		syncPageHosts: (ids: readonly string[]) => {
			held.hosts = ids;
		},
		pageInView: vi.fn(() => false),
	};
	const browsers = {
		publish: vi.fn(),
		prune: vi.fn(),
		screenChanged: vi.fn(),
		commentTargetsMoved: vi.fn(),
		operationsChanged: vi.fn(),
		operatedTabs: vi.fn<BrowserHost["operatedTabs"]>(() => []),
		takeOver: vi.fn(),
	};
	const editors = {
		asking: vi.fn(() => false),
		retire: vi.fn(async () => true),
		discarding: vi.fn(),
		workspaceClosed: vi.fn(),
	};
	const ptyHost = { setBroadcast: vi.fn() };
	const notices = quietNotices();
	const snapshot = (): AppSnapshotWire => wireOf(model);
	const facts = { gone: false, keyboardInSidebar: false };
	const followWorkspaces = vi.fn();
	const showBrowserTab = vi.fn(async () => undefined);
	const fakes = {
		window: fakeOf<ShellWindow>("ShellWindow", window),
		browsers: fakeOf<BrowserHost>("BrowserHost", browsers),
		editors: fakeOf<EditorHost>("EditorHost", editors),
		ptyHost: fakeOf<PtyHostClient>("PtyHostClient", ptyHost),
	};
	const pages = new PagePublication({
		window: () => fakes.window,
		model: () => model,
		snapshot,
		appearance: () => ({ ...defaultConfig().appearance, titleBar: "shown" }),
		notices,
		keyboardInSidebar: () => facts.keyboardInSidebar,
		agentIds: () => new Set(),
		workspaceLabels: () =>
			new Map(snapshot().workspaces.map((one) => [one.id, one.label])),
		followWorkspaces,
		settled: () => undefined,
		showBrowserTab,
		browsers: () => fakes.browsers,
		editors: () => fakes.editors,
		ptyHost: () => fakes.ptyHost,
	});
	const show = (workspace: Workspace) => {
		model.selectContext({ kind: "workspace", workspaceId: workspace.id });
		pages.publishLayoutState();
	};
	const discarded = () =>
		held.trees
			.filter((tree) => tree.discarded === true)
			.map((tree) => tree.workspaceId);
	return {
		model,
		workspaces,
		held,
		window,
		browsers,
		editors,
		ptyHost,
		notices,
		snapshot,
		facts,
		followWorkspaces,
		showBrowserTab,
		pages,
		show,
		discarded,
	};
}

describe("the arrangement", () => {
	it("is the Workspace on screen, with the keyboard in it or in the Sidebar", () => {
		const { workspaces, held, facts, pages, show } = world();
		show(workspaces[0]!);
		expect(held.state).toMatchObject({
			titleBar: "shown",
			surface: { kind: "editor", editorKey: workspaces[0]!.key },
			keyboard: "editor",
		});
		facts.keyboardInSidebar = true;
		pages.publishLayoutState();
		expect(held.state?.keyboard).toBe("sidebar");
	});

	it("has an Editor seen only in the tab on screen, its page kept for any", () => {
		const { model, workspaces, held, pages, show } = world();
		const [workspace] = workspaces;
		show(workspace!);
		expect(pages.editorSeen(workspace!.id)).toBe(true);
		model.setPages(
			workspace!.id,
			openPage(model.pages(workspace!.id), newPage({ kind: "group" }), {
				kind: "tab",
				focus: true,
			}).now,
		);
		pages.publishLayoutState();
		expect(pages.editorSeen(workspace!.id)).toBe(false);
		expect(held.editors).toContain(workspace!.id);
	});

	it("is told to nobody, and moves nothing, once the window is gone", () => {
		const { workspaces, held, facts, browsers, ptyHost, ...rest } = world();
		facts.gone = true;
		rest.show(workspaces[0]!);
		rest.pages.followPages();
		expect(held.state).toBeUndefined();
		expect(rest.followWorkspaces).not.toHaveBeenCalled();
		expect(ptyHost.setBroadcast).not.toHaveBeenCalled();
		expect(browsers.prune).not.toHaveBeenCalled();
	});

	it("is settled after what follows the open Workspaces", () => {
		const { workspaces, held, followWorkspaces, show } = world();
		followWorkspaces.mockImplementation(() => {
			expect(held.trees).toEqual([]);
		});
		show(workspaces[0]!);
		expect(followWorkspaces).toHaveBeenCalledTimes(1);
		expect(held.trees).not.toEqual([]);
	});
});

describe("the tabs that broadcast", () => {
	it("are each told to the pty host as one set on one machine, its Workspace's", () => {
		const { model, workspaces, pages, ptyHost } = world();
		const remote = new Workspace(
			aWorkspaceId("00000000-0000-4000-8000-000000000001"),
			workspaceLocation({
				kind: "ssh",
				host: "build.example.com",
				path: "/srv/api",
			}),
		);
		model.addWorkspace(remote);
		const tab = (
			broadcast: boolean,
			first: string,
			...rest: string[]
		): LayoutTab => ({
			id: aTabId(`tab-${first}`),
			root: {
				kind: "split",
				id: aSplitId(`split-${first}`),
				axis: "row",
				children: [first, ...rest].map((name) => ({
					node: { kind: "pane", ...aNewPane(name), coveredIds: [] },
					weight: 1,
				})),
			},
			focusedId: aPaneId(first),
			...(broadcast ? { broadcast: true } : {}),
		});
		const laid = (...tabs: readonly [LayoutTab, ...LayoutTab[]]) =>
			laidWith({ tabs, activeId: tabs[0].id });
		model.setPages(workspaces[0]!.id, laid(tab(true, "t1", "t2")));
		model.setPages(
			remote.id,
			laid(tab(true, "t3", "t4"), tab(false, "t5", "t6"), tab(true, "t7")),
		);
		pages.publishLayoutState();
		const machine = (workspace: Workspace) =>
			machineStreamKey(workspace.machine);
		expect(machine(remote)).not.toBe(machine(workspaces[0]!));
		expect(ptyHost.setBroadcast).toHaveBeenLastCalledWith([
			{ stream: machine(workspaces[0]!), ids: ["pty-t1", "pty-t2"] },
			{ stream: machine(remote), ids: ["pty-t3", "pty-t4"] },
			{ stream: machine(remote), ids: ["pty-t7"] },
		]);
	});
});

describe("the pages Agents operate", () => {
	/** An Agent at work on the first Workspace's tab `tab`. */
	const operated = (snapshot: AppSnapshotWire, id: string, tab: number) => ({
		...snapshot,
		workspaces: snapshot.workspaces.map((one) =>
			one.id === id
				? {
						...one,
						touches: { [aPageId(`tab${String(tab)}`)]: anAgentId("agent-1") },
					}
				: one,
		),
	});

	it("are followed when which they are has moved, not at every push", () => {
		const { model, workspaces, snapshot, browsers, pages } = world();
		const id = workspaces[0]!.id;
		const { pages: held, layout } = model.pages(id);
		model.setPages(id, {
			layout,
			pages: pagesById([
				...Object.values(held),
				...["tab1", "tab2"].map((one) => ({
					id: aPageId(one),
					content: { kind: "browser" as const },
				})),
			]),
		});
		pages.publishLayoutState();
		const before = browsers.operationsChanged.mock.calls.length;
		pages.publishLayoutState();
		expect(browsers.operationsChanged).toHaveBeenCalledTimes(before);
		pages.publishLayoutState(operated(snapshot(), id, 1));
		pages.publishLayoutState(operated(snapshot(), id, 1));
		expect(browsers.operationsChanged).toHaveBeenCalledTimes(before + 1);
		pages.publishLayoutState(operated(snapshot(), id, 2));
		expect(browsers.operationsChanged).toHaveBeenCalledTimes(before + 2);
		// What is drawn over a page follows the screen at every push.
		expect(browsers.screenChanged).toHaveBeenCalledTimes(5);
	});

	it("are a notice while off screen, whose button goes to the page", () => {
		const { workspaces, window, browsers, notices, pages, showBrowserTab } =
			world();
		const id = workspaces[0]!.id;
		browsers.operatedTabs.mockReturnValue([
			{ workspaceId: id, tabIds: [aPageId("tab3")] },
		]);
		pages.publishLayoutState();
		const [toast] = notices.board.toasts();
		expect(toast?.summary).toBe(
			"app-1 のブラウザをエージェントが操作しています。",
		);
		notices.board.act(toast!.id, 0);
		expect(showBrowserTab).toHaveBeenCalledWith(id, "tab3");
		window.pageInView.mockReturnValue(true);
		pages.publishLayoutState();
		expect(notices.board.toasts()).toEqual([]);
	});
});

describe("the pages of Workspaces not shown recently", () => {
	it("go once the Editor has sent everything, and with the tree they are panes of", async () => {
		const { workspaces, held, editors, show, discarded } = world(
			LIVE_WORKSPACES + 1,
		);
		const first = workspaces[0]!.id;
		const flush = Promise.withResolvers<boolean>();
		editors.retire.mockReturnValue(flush.promise);
		for (const workspace of workspaces) show(workspace);
		expect(editors.retire.mock.calls).toEqual([[first]]);
		// It is still being flushed.
		expect(held.editors).toContain(first);
		expect(held.hosts).toContain(first);
		expect(discarded()).not.toContain(first);
		flush.resolve(true);
		await vi.waitFor(() => {
			expect(discarded()).toContain(first);
		});
		expect(editors.discarding.mock.calls).toEqual([[first]]);
		expect(held.editors).toHaveLength(LIVE_WORKSPACES);
		expect(held.editors).not.toContain(first);
		expect(held.hosts).not.toContain(first);
	});

	it("stay when the Editor could not send everything", async () => {
		const { workspaces, held, editors, show, discarded } = world(
			LIVE_WORKSPACES + 1,
		);
		editors.retire.mockResolvedValue(false);
		for (const workspace of workspaces) show(workspace);
		await editors.retire.mock.results[0]!.value;
		expect(editors.discarding).not.toHaveBeenCalled();
		expect(held.editors).toContain(workspaces[0]!.id);
		expect(discarded()).not.toContain(workspaces[0]!.id);
	});

	it("stay when their Workspace was shown again while they were flushed", async () => {
		const { workspaces, held, editors, show } = world(LIVE_WORKSPACES + 1);
		const first = workspaces[0]!;
		const flush = Promise.withResolvers<boolean>();
		editors.retire.mockReturnValueOnce(flush.promise);
		// The one retired as `first` comes back.
		editors.retire.mockResolvedValue(false);
		for (const workspace of workspaces) show(workspace);
		show(first);
		flush.resolve(true);
		await editors.retire.mock.results[0]!.value;
		expect(editors.discarding).not.toHaveBeenCalled();
		expect(held.editors).toContain(first.id);
	});

	it("are let go when their Workspace closes, its Editor told once", () => {
		const { model, workspaces, held, editors, pages, show } = world(2);
		for (const workspace of workspaces) show(workspace);
		const gone = workspaces[0]!.id;
		model.closeWorkspace(gone, drawn(model));
		pages.publishLayoutState();
		pages.publishLayoutState();
		expect(editors.workspaceClosed.mock.calls).toEqual([[gone]]);
		expect(held.editors).toEqual([workspaces[1]!.id]);
	});
});

describe("a page host's page", () => {
	it("says its tab, for each Workspace whose page host is in the window", () => {
		const { workspaces, held, browsers, pages, show } = world(2);
		for (const workspace of workspaces) show(workspace);
		browsers.publish.mockClear();
		pages.publishTabs();
		expect(browsers.publish.mock.calls.map(([id]) => id as string)).toEqual(
			held.hosts,
		);
		expect(held.hosts).toHaveLength(2);
	});
});

describe("the Editor page made ahead", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});
	/** `count` Workspaces whose trees have a terminal and no Editor. */
	const terminals = (count = 1) => {
		const made = world(count);
		for (const [index, workspace] of made.workspaces.entries())
			made.model.setPages(
				workspace.id,
				laidWith(single(aNewPane(`terminal${String(index + 1)}`))),
			);
		return made;
	};

	it("is the Workspace's on screen, once the arrangement has rested", () => {
		const { workspaces, held, pages, show } = terminals(2);
		show(workspaces[0]!);
		vi.advanceTimersByTime(EDITOR_AHEAD_MS - 1);
		// The arrangement moves.
		pages.publishLayoutState();
		vi.advanceTimersByTime(EDITOR_AHEAD_MS - 1);
		expect(held.editors).toEqual([]);
		vi.advanceTimersByTime(1);
		expect(held.editors).toEqual([workspaces[0]!.id]);
	});

	it("is not made for a Workspace only passed through", () => {
		const { workspaces, held, show } = terminals(2);
		show(workspaces[0]!);
		show(workspaces[1]!);
		vi.advanceTimersByTime(EDITOR_AHEAD_MS);
		expect(held.editors).toEqual([workspaces[1]!.id]);
	});

	it("is made once: one discarded comes back only when it is wanted", async () => {
		const { workspaces, held, editors, show } = terminals(LIVE_WORKSPACES + 1);
		for (const workspace of workspaces) {
			show(workspace);
			vi.advanceTimersByTime(EDITOR_AHEAD_MS);
		}
		await vi.waitFor(() => {
			expect(editors.discarding.mock.calls).toEqual([[workspaces[0]!.id]]);
		});
		show(workspaces[0]!);
		vi.advanceTimersByTime(EDITOR_AHEAD_MS);
		expect(held.editors).not.toContain(workspaces[0]!.id);
	});

	it("is told that its Workspace closed", () => {
		const { model, workspaces, editors, pages, show } = terminals();
		show(workspaces[0]!);
		vi.advanceTimersByTime(EDITOR_AHEAD_MS);
		model.closeWorkspace(workspaces[0]!.id, drawn(model));
		pages.publishLayoutState();
		expect(editors.workspaceClosed).toHaveBeenCalledWith(workspaces[0]!.id);
	});
});
