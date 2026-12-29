import type { PageName, PaneLabels } from "../../model/pageKinds.js";
import { nextMoment } from "../../model/waiting.testKit.js";
import type { WorkspaceId } from "../../model/ids.js";
import { aPtySpec } from "../pty/ptyServer.testKit.js";
import {
	aPageId,
	aWorkspaceId,
	anAgentId,
	aBrowserTabId,
} from "../../model/ids.testKit.js";
import type { PageId } from "../../model/pageId.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	allPanes,
	paneIdsOf,
	panesIn,
	type WorkspaceLayout,
} from "../../model/layoutShape.js";
import { pageLabel } from "../../model/pageLabel.js";
import { FakePtyServer } from "../pty/fakePtyServer.testKit.js";
import { takeIn } from "./pageAgreement.js";

import { EndRefused, type PageEntry, type PageKindPort } from "./ports.js";
import { endWorkspaceTerminals, terminalPages } from "./terminalPages.js";
import { TerminalNames } from "./terminalNames.js";
import { TerminalPlaces } from "./terminalPlaces.js";
import { TreeLayout } from "./treeLayout.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";

const W = aWorkspaceId("11111111-1111-4111-8111-111111111111");
const CONTAINER_TERMINAL = {
	docker: "docker",
	containerId: "c1",
	mark: "m1",
};
const SHELL = { command: [], keep: false };

function setup(
	server = new FakePtyServer(),
	start: WorkspaceLayout | undefined = undefined,
	more: readonly PageKindPort[] = [],
	opened = true,
	places = new TerminalPlaces(
		join(mkdtempSync(join(tmpdir(), "places-")), "places.json"),
	),
	started: () => Promise<unknown> = () => Promise.resolve(),
) {
	let layout: WorkspaceLayout | undefined = start;
	let ended: string | undefined;
	const writes: (WorkspaceLayout | undefined)[] = [];
	const told: string[] = [];
	const notAnew: unknown[] = [];
	const labels: ReadonlyMap<string, string>[] = [];
	let looks: Readonly<Record<string, string>> = {};
	let said: PaneLabels = { labels: new Map(), looks: new Map() };
	/** What each pane was called as each tree was laid out. */
	const drawn: (readonly (string | undefined)[])[] = [];
	const tree = new TreeLayout(
		{
			started,
			layout: (workspaceId) => (workspaceId === W ? layout : undefined),
			opened: () => opened,
			setLayout: (_w, next, why) => {
				layout = next;
				ended = next === undefined ? why : undefined;
				writes.push(next);
				drawn.push(allPanes(next).map((one) => labels.at(-1)?.get(one.id)));
			},
			ended: () => ended,
			labels: () => said,
			setLabels: (_w, next) => {
				said = next;
				labels.push(next.labels);
				looks = Object.fromEntries(next.looks);
			},
			notAnew: (failure) => notAnew.push(failure),
			tell: (message) => told.push(message),
		},
		[
			terminalPages({
				ptys: () => Promise.resolve(server),
				root: () => "/work/alpha",
				machine: () => THIS_MACHINE,
				names: new TerminalNames(() => undefined),
				watch: () => undefined,
				places,
				containerShell: (_workspaceId, folder) =>
					Promise.resolve({
						command: [
							"docker",
							"exec",
							"-it",
							"-w",
							folder ?? "/workspace",
							"c1",
							"sh",
						],
						env: {},
						title: "container c1",
						terminal: CONTAINER_TERMINAL,
					}),
			}),
			...more,
		],
	);
	tree.setArea(W, { cols: 100, rows: 40 });
	return {
		server,
		tree,
		layout: () => layout,
		/** The Workspace is closed: its tree goes with it. */
		close: () => {
			layout = undefined;
		},
		ended: () => ended,
		writes,
		notAnew,
		told,
		places,
		/** What the panes were last called, by id. */
		labels: () => Object.fromEntries(labels.at(-1) ?? []),
		published: labels,
		looks: () => looks,
		drawn,
	};
}

describe("before the pages can be asked for", () => {
	it("the panes that are there are gone to; what reads the pages waits, and holds nothing up", async () => {
		const server = new FakePtyServer();
		const before = setup(server);
		const one = await started(before.tree);
		const two = await before.tree.newTab(W, {
			focus: true,
			what: { kind: "new", of: "terminal" },
		});
		const programs = Promise.withResolvers<void>();
		const { tree, layout } = setup(
			server,
			before.layout(),
			[],
			true,
			before.places,
			() => programs.promise,
		);
		let read = false;
		const list = tree.list(W).then((panes) => {
			read = true;
			return panes;
		});
		expect(tree.known(W)!.map((pane) => pane.id)).toEqual([one, two]);
		await tree.focus(W, one);
		expect(layout()!.active).toBe(0);
		expect(read).toBe(false);
		programs.resolve();
		expect((await list)!.map((pane) => pane.id)).toEqual([one, two]);
	});
});

/**
 * The Workspace's first terminal, started as the person starts one: a
 * Workspace starts none by itself.
 */
async function started(tree: TreeLayout): Promise<PageId> {
	return tree.newTab(W, { focus: true, what: { kind: "new", of: "terminal" } });
}

describe("a new pane's name", () => {
	it("is a terminal's own before its PTY is there: the machine's shell and the folder it starts in", async () => {
		const { tree, drawn, labels, server } = setup();
		// The first on a machine: what its shell is has not been read yet.
		await started(tree);
		await tree.list(W);
		await tree.newTab(W, {
			focus: true,
			what: {
				kind: "new",
				of: "terminal",
				terminal: { ...SHELL, cwd: "/work/api" },
			},
		});
		expect(drawn.at(-1)).toEqual(["sh · alpha", "sh · api"]);
		await tree.newTab(W, {
			focus: true,
			what: {
				kind: "new",
				of: "terminal",
				terminal: { command: ["make", "watch"], keep: false },
			},
		});
		expect(drawn.at(-1)).toEqual(["sh · alpha", "sh · api", "make watch"]);
		// What a shell is called once it is read is what it was called.
		await tree.list(W);
		expect(server.ptys.size).toBe(3);
		expect(Object.values(labels()).slice(0, 2)).toEqual(
			drawn.at(-1)!.slice(0, 2),
		);
	});

	it("comes with the pane of a page made before it", async () => {
		const pages = new Map<string, PageEntry>();
		const { tree, drawn } = setup(undefined, undefined, [
			fakeOf<PageKindPort>("PageKindPort", {
				of: "browser",
				pages: () => Promise.resolve([...pages.values()]),
				make: () => {
					pages.set("1", { id: "1", label: "新しいタブ" });
					return Promise.resolve("1");
				},
				paneIsPage: undefined,
				nameOf: undefined,
				again: undefined,
				same: undefined,
				context: undefined,
				variants: undefined,
				resumable: undefined,
			}),
		]);
		await tree.newTab(W, {
			focus: true,
			what: { kind: "new", of: "browser" },
		});
		expect(drawn.at(-1)).toEqual(["新しいタブ"]);
	});
});

describe("a Workspace's terminal laid out by DevHub", () => {
	it("an empty Workspace stays empty when it is seen: nothing starts a terminal", async () => {
		const { server, tree, layout } = setup();
		await tree.shown(W, { cols: 100, rows: 40 });
		expect(await tree.ensure(W)).toBeUndefined();
		expect(server.ptys.size).toBe(0);
		expect(layout()).toBeUndefined();
	});

	it("ends a terminal whose Workspace closed while it was being made: none is left without a pane", async () => {
		const { server, tree, layout, close } = setup();
		const starts = Promise.withResolvers<void>();
		const spawn = server.spawn.bind(server);
		server.spawn = async (spec) => {
			await starts.promise;
			return spawn(spec);
		};
		const made = started(tree);
		await vi.waitFor(() => {
			expect(layout()).toBeDefined();
		});
		close();
		starts.resolve();
		await expect(made).rejects.toThrow(/開いている間にペーンが閉じたため/u);
		expect(server.ptys.size).toBe(0);
	});

	it("starts no terminal in a Workspace that is not open, and asks for none of its pages", async () => {
		const asked: string[] = [];
		const agents: PageKindPort = fakeOf<PageKindPort>("PageKindPort", {
			of: "agent",
			pages: (workspaceId: WorkspaceId) => {
				asked.push(workspaceId);
				return Promise.resolve([]);
			},
			paneIsPage: undefined,
			make: undefined,
			again: undefined,
			same: undefined,
			context: undefined,
			variants: undefined,
			resumable: undefined,
		});
		const { server, tree, layout } = setup(
			undefined,
			undefined,
			[agents],
			false,
		);
		await expect(started(tree)).rejects.toThrow(
			"このワークスペースはまだ開いていないため、ターミナルを開けません。",
		);
		expect(asked).toContain(W);
		expect(server.ptys.size).toBe(0);
		expect(layout()).toBeUndefined();
	});

	it("a terminal started in it is one shell pane at the whole area", async () => {
		const { server, tree, layout } = setup();
		const first = await started(tree);
		expect(await tree.ensure(W)).toBe(first);
		const spec = server.ptys.get(first)!.spec;
		expect(spec).toMatchObject({
			owner: { kind: "terminal" },
			workspaceId: W,
			root: "/work/alpha",
			size: { cols: 100, rows: 40 },
			keepAfterExit: false,
		});
		expect(spec.command).toBeUndefined();
		expect(panesIn(layout()!)).toEqual([{ id: first, tab: 0 }]);
	});

	it("opens a tab for a command with its variables and its title", async () => {
		const { server, tree, layout } = setup();
		const first = await started(tree);
		const id = await tree.newTab(W, {
			focus: true,
			what: {
				kind: "new",
				of: "terminal",
				terminal: {
					command: ["docker", "exec", "-it", "box", "bash"],
					env: { DOCKER_HOST: "unix:///run/d.sock" },
					keep: false,
					title: "container box",
				},
			},
		});
		expect(server.ptys.get(id)!.spec).toMatchObject({
			command: {
				file: "docker",
				args: ["exec", "-it", "box", "bash"],
				env: { DOCKER_HOST: "unix:///run/d.sock" },
			},
			title: "container box",
		});
		expect(layout()!.active).toBe(1);
		expect(panesIn(layout()!)).toEqual([
			{ id: first, tab: 0 },
			{ id, tab: 1 },
		]);
	});

	it("tells a new pane's id once the tree holds it and before its program starts (LaidOut)", async () => {
		const { server, tree, layout } = setup();
		const told: { pane: string; held: boolean; started: boolean }[] = [];
		const laid = (pane: string) => {
			told.push({
				pane,
				held: panesIn(layout()!).some((one) => one.id === pane),
				started: server.ptys.has(pane),
			});
		};
		const what = { kind: "new", of: "terminal", terminal: SHELL } as const;
		const first = await tree.newTab(W, { focus: true, what, laid });
		const second = await tree.split(W, first, "right", {
			focus: true,
			what,
			laid,
		});
		expect(told).toEqual([
			{ pane: first, held: true, started: false },
			{ pane: second, held: true, started: false },
		]);
	});

	it("a terminal in the container: its shell run from the machine, marked, and a terminal opened from it starts there too", async () => {
		const { server, tree } = setup();
		await started(tree);
		// As a window on a container file asks for it (`PaneContext`).
		const id = await tree.newTab(W, {
			focus: true,
			what: {
				kind: "new",
				of: "terminal",
				terminal: {
					command: [],
					keep: false,
					container: true,
					cwd: "/workspace/src",
				},
			},
		});
		expect(server.ptys.get(id)!.spec).toMatchObject({
			command: {
				file: "docker",
				args: ["exec", "-it", "-w", "/workspace/src", "c1", "sh"],
			},
			// The PTY's own folder is the machine's: the Workspace's.
			root: "/work/alpha",
			context: CONTAINER_TERMINAL,
			title: "container c1",
		});
		// Its context is the container: "the same" and a split from it go there.
		const pane = (await tree.list(W))!.find((one) => one.id === id)!;
		expect(pane.program?.container).toBe(true);
		expect(tree.kinds.context(W, pane)).toEqual({ container: true });
		expect(tree.kinds.same(W, pane, false)).toEqual({
			kind: "new",
			of: "terminal",
			terminal: { command: [], keep: false, container: true },
		});
		// A machine's terminal: its folder, on the machine.
		const first = (await tree.list(W))!.find((one) => one.id !== id)!;
		expect(tree.kinds.context(W, first)).toEqual({ cwd: "/work/alpha" });
	});

	it("spawns a split's PTY at the size of its pane", async () => {
		const { server, tree } = setup();
		const first = await started(tree);
		const id = await tree.split(W, first, "right", {
			size: { cells: 30 },
			focus: true,
			what: {
				kind: "new",
				of: "terminal",
				terminal: { command: ["htop", "-d", "5"], cwd: "/tmp", keep: true },
			},
		});
		expect(server.ptys.get(id)!.spec).toMatchObject({
			root: "/tmp",
			command: { file: "htop", args: ["-d", "5"] },
			size: { cols: 30, rows: 40 },
			keepAfterExit: true,
			// What it is called until it says otherwise, and once it has ended.
			title: "htop -d 5",
		});
		const panes = (await tree.list(W))!;
		expect(panes.map((pane) => [pane.id, pane.width, pane.active])).toEqual([
			[first, 70, false],
			[id, 30, true],
		]);
	});

	it("calls every pane by the one rule after a restart, a tab never shown included, and anew as its program changes", async () => {
		const server = new FakePtyServer();
		const before = setup(server);
		const first = await started(before.tree);
		const second = await before.tree.newTab(W, {
			focus: false,
			what: {
				kind: "new",
				of: "terminal",
				terminal: { command: ["htop"], keep: false },
			},
		});
		server.show(second, "", "htop - load");
		// DevHub again: the tree from the state file, nothing drawn yet.
		const { tree, labels, published } = setup(server, before.layout());
		await tree.list(W);
		expect(labels()).toEqual({
			[first]: "sh · alpha",
			[second]: "htop - load",
		});
		const count = published.length;
		tree.relabel(
			[W],
			"terminal",
			first,
			pageLabel({ title: "", command: "vim", cwd: "/w/devhub" }),
		);
		expect(labels()[first]).toBe("vim · devhub");
		// The same facts again say nothing new.
		tree.relabel(
			[W],
			"terminal",
			first,
			pageLabel({ title: "", command: "vim", cwd: "/w/devhub" }),
		);
		expect(published.length).toBe(count + 1);
		// Another Workspace's PTY is not this one's to call.
		tree.relabel([W], "terminal", "rother001", "x");
		expect(labels()).not.toHaveProperty("rother001");
	});

	it("drops a pane whose PTY is gone and takes in a PTY it did not hold", async () => {
		const { server, tree, layout } = setup();
		const first = await started(tree);
		const second = await tree.split(W, first, "down", {
			focus: false,
			what: { kind: "new", of: "terminal", terminal: SHELL },
		});
		server.end(second);
		await server.spawn(
			aPtySpec({
				id: aPageId("rstray001"),
				owner: { kind: "terminal" },
				workspaceId: W,
				root: "/",
			}),
		);
		// Another Workspace's PTY, and an Agent's: neither is this tree's.
		await server.spawn(
			aPtySpec({
				id: aPageId("rother001"),
				owner: { kind: "terminal" },
				workspaceId: aWorkspaceId("22222222-2222-4222-8222-222222222222"),
				root: "/",
			}),
		);
		const panes = (await tree.list(W))!;
		expect(panes.map((pane) => pane.id)).toEqual([first, "rstray001"]);
		expect(panesIn(layout()!)).toEqual([
			{ id: first, tab: 0 },
			{ id: "rstray001", tab: 1 },
		]);
	});

	it("has no terminal once its last pane ends, and none is made by reading", async () => {
		const { server, tree, layout } = setup();
		const first = await started(tree);
		server.end(first);
		expect(await tree.list(W)).toBeUndefined();
		expect(layout()).toBeUndefined();
		expect(server.ptys.size).toBe(0);
	});

	it("takes out a pane the stream says ended, in whichever Workspace holds it", async () => {
		const setupServer = setup();
		const { tree, layout } = setupServer;
		const first = await started(tree);
		const second = await tree.newTab(W, {
			focus: true,
			what: { kind: "new", of: "terminal", terminal: SHELL },
		});
		const { server } = setupServer;
		server.end(second);
		tree.exited(
			[aWorkspaceId("33333333-3333-4333-8333-333333333333"), W],
			"terminal",
			second,
			(f) => {
				throw f;
			},
		);
		await nextMoment();
		expect(panesIn(layout()!)).toEqual([{ id: first, tab: 0 }]);
	});

	it("says a failed reading of an ended page, unless the Workspace was closed meanwhile", async () => {
		const { server, tree, close } = setup();
		const only = await started(tree);
		server.list = () => Promise.reject(new Error("not open any more"));
		const said: unknown[] = [];
		const ended = async (meanwhile: () => void) => {
			tree.exited([W], "terminal", only, (f) => said.push(f));
			meanwhile();
			await nextMoment();
		};
		await ended(() => undefined);
		expect(said).toHaveLength(1);
		await ended(close);
		expect(said).toHaveLength(1);
	});

	it("keeps a pane kept after its program when its program ends", async () => {
		const { server, tree, layout } = setup();
		const first = await started(tree);
		const kept = await tree.newTab(W, {
			focus: false,
			what: {
				kind: "new",
				of: "terminal",
				terminal: { command: ["true"], keep: true },
			},
		});
		tree.exited([W], "terminal", kept, (f) => {
			throw f;
		});
		await nextMoment();
		expect(panesIn(layout()!).map((one) => one.id)).toEqual([first, kept]);
		expect(server.ptys.has(kept)).toBe(true);
	});

	it("refuses a layout call with no terminal, saying how to start one", async () => {
		const { tree } = setup();
		await expect(tree.zoom(W, aPageId("rnone0001"))).rejects.toThrow(
			/'pane tab new' でターミナルを始めてください/u,
		);
	});

	it("ends a closed Workspace's terminal PTYs, and nothing else of the machine's", async () => {
		const { server, tree } = setup();
		const first = await started(tree);
		const other = "22222222-2222-4222-8222-222222222222";
		for (const [id, owner, workspaceId] of [
			["rother001", { kind: "terminal" }, other],
			["e1", { kind: "agent", agentId: anAgentId("a1") }, W],
		] as const)
			await server.spawn(
				aPtySpec({
					id: aPageId(id),
					owner,
					workspaceId: aWorkspaceId(workspaceId),
					root: "/",
				}),
			);
		await endWorkspaceTerminals(server, W);
		const left = (await server.list()).map((pty) => pty.id).sort();
		expect(left).not.toContain(first);
		expect(left).toEqual(["e1", "rother001"]);
	});

	it("takes moved panes back as the tabs they were in, in order, and the rest as tabs", () => {
		const pane = (id: PageId) => ({
			kind: "pane" as const,
			id,
			of: "terminal" as const,
		});
		const split = {
			kind: "split" as const,
			axis: "row" as const,
			children: [
				{ node: pane(aPageId("ra0000001")), weight: 80 },
				{ node: pane(aPageId("ra0000002")), weight: 79 },
				{ node: pane(aPageId("ra0000003")), weight: 1 },
			],
		};
		const first = {
			group: "ws-a",
			order: 0,
			active: false,
			focused: aPageId("ra0000002"),
			root: split,
		};
		const second = {
			group: "ws-a",
			order: 1,
			active: true,
			focused: aPageId("ra0000004"),
			zoomed: aPageId("ra0000004"),
			root: pane(aPageId("ra0000004")),
		};
		// One pane of the first tab is gone (its program ended meanwhile).
		const layout = takeIn(undefined, "terminal", [
			{ id: aPageId("ra0000004"), adopted: second },
			{ id: aPageId("ra0000002"), adopted: first },
			{ id: aPageId("ra0000001"), adopted: first },
			{ id: aPageId("rplain001") },
		])!;
		expect(layout.active).toBe(1);
		expect(layout.tabs.map((tab) => paneIdsOf(tab.root))).toEqual([
			["ra0000001", "ra0000002"],
			["ra0000004"],
			["rplain001"],
		]);
		expect(layout.tabs[0]!.focused).toBe("ra0000002");
		expect(layout.tabs[1]!.zoomed).toBe("ra0000004");
		// Into a tree there already: after its tabs, the one on screen kept.
		const more = takeIn(layout, "terminal", [{ id: aPageId("rplain002") }])!;
		expect(more.active).toBe(1);
		expect(paneIdsOf(more.tabs[3]!.root)).toEqual(["rplain002"]);
	});
});

describe("a locked tab, through the tree", () => {
	const LOCKED: WorkspaceLayout = {
		tabs: [
			{
				root: {
					kind: "split",
					axis: "row",
					children: [
						{
							node: {
								kind: "pane",
								id: aPageId("rboard001"),
								of: "board",
								page: "graph",
							},
							weight: 1,
						},
						{
							node: {
								kind: "pane",
								id: aPageId("rlead0001"),
								of: "agent",
								page: anAgentId("a-1"),
							},
							weight: 1,
						},
					],
				},
				focused: aPageId("rlead0001"),
				locked: true,
			},
		],
		active: 0,
	};
	const locked = () => {
		const board = kind("board");
		board.pages.set("graph", { id: "graph", label: "グラフ" });
		const agent = kind("agent");
		agent.pages.set("a-1", { id: "a-1", label: "Leader" });
		const editor = kind("editor", { makes: true });
		return {
			...setup(new FakePtyServer(), LOCKED, [
				board.port,
				agent.port,
				editor.port,
			]),
			agent,
			editor,
		};
	};

	it("keeps its panes when a page is gone; what runs beside it is taken in as an ordinary tab", async () => {
		const { tree, layout, agent, server } = locked();
		agent.pages.delete("a-1");
		await server.spawn(
			aPtySpec({
				id: aPageId("rstray001"),
				owner: { kind: "terminal" },
				workspaceId: W,
				root: "/",
			}),
		);
		await tree.list(W);
		expect(layout()!.tabs[0]).toEqual(LOCKED.tabs[0]);
		expect(layout()!.tabs).toHaveLength(2);
		expect(panesIn(layout()!).map((one) => one.id)).toEqual([
			"rboard001",
			"rlead0001",
			"rstray001",
		]);
	});

	it("lists its panes, the one with the keyboard among them, with no page of theirs read", async () => {
		// The app's own: no port reads the board, and the leader is not started.
		const editor = kind("editor", { makes: true });
		const { tree } = setup(new FakePtyServer(), LOCKED, [editor.port]);
		const listed = await tree.list(W);
		expect(
			listed?.map((one) => [one.id, one.of, one.active, one.locked]),
		).toEqual([
			["rboard001", "board", false, true],
			["rlead0001", "agent", true, true],
		]);
	});

	it("refuses a close in a sentence, ending nothing", async () => {
		const { tree, layout, agent } = locked();
		await expect(tree.close(W, [aPageId("rlead0001")], true)).rejects.toThrow(
			/固定され/u,
		);
		expect(agent.ended).toEqual([]);
		expect(layout()).toEqual(LOCKED);
	});

	it("a pane asked for in it is made in a tab of its own, then beside that tab's pane: the locked tab is as it was", async () => {
		const { tree, layout } = locked();
		const what = { kind: "new", of: "editor" } as const;
		const first = await tree.split(W, aPageId("rlead0001"), "right", {
			focus: true,
			what,
		});
		expect(layout()!.tabs[0]).toEqual(LOCKED.tabs[0]);
		expect(layout()!.tabs).toHaveLength(2);
		expect(layout()!.active).toBe(1);
		// The next one, asked for without the keys: the same ordinary tab,
		// and the screen stays where it is.
		await tree.selectTab(W, 0);
		const second = await tree.split(W, aPageId("rboard001"), "down", {
			focus: false,
			what,
		});
		expect(layout()!.tabs).toHaveLength(2);
		expect(layout()!.active).toBe(0);
		expect(
			panesIn({ tabs: [layout()!.tabs[1]!], active: 0 }).map((one) => one.id),
		).toEqual([first, second]);
		// A tab made beside it, and closed again.
		const third = await tree.newTab(W, { focus: true, what });
		expect(layout()!.tabs).toHaveLength(3);
		await tree.close(W, [third], true);
		expect(layout()!.tabs).toHaveLength(2);
		expect(layout()!.tabs[0]).toEqual(LOCKED.tabs[0]);
	});

	it("an open goes over the pane, and closing it shows what was there", async () => {
		const { tree, layout } = locked();
		const what = { kind: "new", of: "editor" } as const;
		const over = await tree.split(W, aPageId("rlead0001"), "right", {
			focus: true,
			what,
			orOver: true,
		});
		expect(panesIn(layout()!).map((one) => one.id)).toEqual([
			"rboard001",
			over,
		]);
		await expect(tree.detach(W, over)).rejects.toThrow(/固定され/u);
		await tree.close(W, [over], false, true);
		expect(layout()).toEqual(LOCKED);
	});
});

describe("two bound panes, through the tree", () => {
	it("close together or not at all: a refusal of either keeps both", async () => {
		const editor = kind("editor", { makes: true });
		const { tree, layout } = setup(undefined, undefined, [editor.port]);
		const first = await started(tree);
		const window = await tree.split(W, first, "right", {
			focus: true,
			what: { kind: "new", of: "editor" },
		});
		const preview = await tree.split(W, window, "right", {
			focus: false,
			what: { kind: "new", of: "editor" },
			bound: true,
		});
		const panes = (await tree.list(W))!;
		expect(panes.find((one) => one.id === window)!.bound).toBe(preview);
		expect(panes.find((one) => one.id === preview)!.bound).toBe(window);
		await tree.close(W, [preview], false);
		expect(panesIn(layout()!).map((one) => one.id)).toEqual([first]);
		expect(editor.ended).toHaveLength(2);
	});

	it("a refusal of one keeps both", async () => {
		const editor = kind("editor", { makes: true, refuse: "unsaved" });
		const { tree, layout } = setup(undefined, undefined, [editor.port]);
		const first = await started(tree);
		const window = await tree.split(W, first, "right", {
			focus: true,
			what: { kind: "new", of: "editor" },
		});
		const preview = await tree.split(W, window, "right", {
			focus: false,
			what: { kind: "new", of: "editor" },
			bound: true,
		});
		await expect(tree.close(W, [window], false)).rejects.toThrow();
		expect(panesIn(layout()!).map((one) => one.id)).toEqual([
			first,
			window,
			preview,
		]);
		expect(editor.ended).toEqual([]);
	});
});

describe("a bound pane whose partner's page ended by itself", () => {
	const pair = async () => {
		const editor = kind("editor", { makes: true });
		const made = setup(undefined, undefined, [editor.port]);
		const first = await started(made.tree);
		const window = await made.tree.split(W, first, "right", {
			focus: true,
			what: { kind: "new", of: "editor" },
		});
		return { ...made, editor, first, window };
	};

	it("is closed too, what it owns ended", async () => {
		const { tree, layout, editor, first, window, told } = await pair();
		const preview = await tree.split(W, window, "right", {
			focus: false,
			what: { kind: "new", of: "editor" },
			bound: true,
		});
		const page = allPanes(layout()!).find((one) => one.id === preview)!;
		// The preview's window closed in the Editor, not by its pane.
		editor.pages.delete(page.page ?? page.id);
		await tree.list(W);
		expect(panesIn(layout()!).map((one) => one.id)).toEqual([first]);
		expect(editor.ended).toHaveLength(1);
		expect(told).toEqual([]);
	});

	it("stays, an ordinary pane, and says why, when its kind refuses", async () => {
		const editor = kind("editor", { makes: true, refuse: "unsaved" });
		const { tree, layout, told } = setup(undefined, undefined, [editor.port]);
		const first = await started(tree);
		const window = await tree.split(W, first, "right", {
			focus: true,
			what: { kind: "new", of: "editor" },
		});
		const preview = await tree.split(W, window, "right", {
			focus: false,
			what: { kind: "new", of: "editor" },
			bound: true,
		});
		const page = allPanes(layout()!).find((one) => one.id === preview)!;
		editor.pages.delete(page.page ?? page.id);
		const panes = (await tree.list(W))!;
		expect(panes.map((one) => one.id)).toEqual([first, window]);
		expect(panes.find((one) => one.id === window)!.bound).toBeUndefined();
		expect(editor.ended).toEqual([]);
		expect(told).toHaveLength(1);
		expect(told[0]).toMatch(/残しました。$/u);
	});

	it("closed alone (`--alone`), the partner stays and nothing is said", async () => {
		const { tree, layout, editor, first, window, told } = await pair();
		const preview = await tree.split(W, window, "right", {
			focus: false,
			what: { kind: "new", of: "editor" },
			bound: true,
		});
		await tree.close(W, [preview], false, false, true);
		expect(panesIn(layout()!).map((one) => one.id)).toEqual([first, window]);
		expect(editor.ended).toHaveLength(1);
		expect(told).toEqual([]);
	});
});

describe("an arrangement that did not read", () => {
	it("takes back in everything still running, each in a tab of its own: terminals, Agents and Editor windows", async () => {
		const server = new FakePtyServer();
		await server.spawn(
			aPtySpec({
				id: aPageId("rterm0001"),
				owner: { kind: "terminal" },
				workspaceId: W,
				root: "/",
			}),
		);
		const agent = kind("agent");
		agent.pages.set("a-1", { id: "a-1", label: "Agent" });
		const editor = kind("editor");
		editor.pages.set("1", { id: "1", label: "a.ts" });
		editor.pages.set("2", { id: "2", label: "b.ts" });
		// No layout: the saved one was left out (`decodeTerminalLayout`).
		const { tree, layout } = setup(server, undefined, [
			agent.port,
			editor.port,
		]);
		const panes = (await tree.list(W))!;
		expect(panes.map((pane) => [pane.of, pane.page]).sort()).toEqual(
			[
				["agent", "a-1"],
				["editor", "1"],
				["editor", "2"],
				["terminal", "rterm0001"],
			].sort(),
		);
		expect(layout()!.tabs).toHaveLength(4);
		// Nothing ended.
		expect([...server.ptys.keys()]).toEqual(["rterm0001"]);
		expect(agent.ended).toEqual([]);
		expect(editor.ended).toEqual([]);
	});
});

describe("terminals whose programs were not seen to end", () => {
	it("a dead tmux server: the tree goes, saying why, and nothing starts until the person starts a terminal", async () => {
		const { server, tree, layout, ended } = setup();
		const first = await started(tree);
		await tree.split(W, first, "right", {
			focus: false,
			what: { kind: "new", of: "terminal", terminal: SHELL },
		});
		for (const id of [...server.ptys.keys()]) server.end(id);
		tree.serverLost([W]);
		await tree.list(W);
		expect(layout()).toBeUndefined();
		expect(ended()).toMatch(/予期せず終了しました。ペーン 2 個/);
		// The page shown again starts nothing in their pane.
		await tree.shown(W, { cols: 100, rows: 40 });
		expect(server.ptys.size).toBe(0);
		expect(ended()).toBeDefined();
		// The person's new terminal is the next one, and the sentence goes.
		await tree.newTab(W, {
			focus: true,
			what: { kind: "new", of: "terminal", terminal: SHELL },
		});
		expect(server.ptys.size).toBe(1);
		expect(ended()).toBeUndefined();
	});

	it("terminals gone at the first reading of a run: a new shell where each was, in its own pane, said once and as no failure", async () => {
		const before = setup();
		const kept = await started(before.tree);
		const moved = await before.tree.newTab(W, {
			focus: true,
			what: { kind: "new", of: "terminal", terminal: SHELL },
		});
		const inside = await before.tree.newTab(W, {
			focus: true,
			what: {
				kind: "new",
				of: "terminal",
				terminal: { ...SHELL, container: true },
			},
		});
		before.places.moved(moved, "/work/alpha/src");
		before.places.moved(inside, "/home/user");
		const layout = before.layout();
		// The machine restarted: no PTY is left. A page draws its pane at once.
		const after = setup(undefined, layout, [], true, before.places);
		await after.tree.made(W, "terminal", moved);
		expect([...after.server.ptys.keys()].sort()).toEqual(
			[kept, moved, inside].sort(),
		);
		expect(after.layout()).toEqual(layout);
		const spec = (id: string) => after.server.ptys.get(id)!.spec;
		expect(spec(kept).root).toBe("/work/alpha");
		expect(spec(moved)).toMatchObject({
			root: "/work/alpha/src",
			keepAfterExit: false,
		});
		expect(spec(moved).command).toBeUndefined();
		expect(spec(inside)).toMatchObject({
			context: CONTAINER_TERMINAL,
			command: { file: "docker" },
		});
		expect(after.told).toEqual([expect.stringContaining("新しいシェル")]);
		expect(after.notAnew).toEqual([]);
		// Once a run: one that ends now leaves, as any whose program ended.
		after.server.end(moved);
		expect((await after.tree.list(W))!.map((pane) => pane.id)).toEqual([
			kept,
			inside,
		]);
		expect(after.told).toHaveLength(1);
	});

	it("a terminal whose folder is gone opens in the Workspace's; one that cannot be opened says why and leaves", async () => {
		const before = setup();
		const pane = await started(before.tree);
		before.places.moved(pane, "/work/gone");
		const server = new FakePtyServer();
		const spawn = server.spawn.bind(server);
		server.spawn = (spec) =>
			spec.root === "/work/gone"
				? Promise.reject(new Error("no such folder"))
				: spawn(spec);
		const after = setup(server, before.layout(), [], true, before.places);
		await after.tree.list(W);
		expect(server.ptys.get(pane)!.spec.root).toBe("/work/alpha");
		expect(after.notAnew).toEqual([]);

		const none = new FakePtyServer();
		none.spawn = () => Promise.reject(new Error("no tmux"));
		const failed = setup(none, before.layout(), [], true, before.places);
		await failed.tree.list(W);
		expect(failed.notAnew).toEqual([new Error("no tmux")]);
		expect(failed.layout()).toBeUndefined();
		expect(failed.told).toEqual([]);
	});

	it("a machine that does not answer yet: its terminals stay as they are, and are read once it does", async () => {
		const before = setup();
		const pane = await started(before.tree);
		const server = new FakePtyServer();
		const list = server.list.bind(server);
		server.list = () => Promise.reject(new Error("no route to host"));
		const after = setup(server, before.layout(), [], true, before.places);
		await expect(after.tree.list(W)).rejects.toThrow("no route to host");
		expect(after.layout()).toEqual(before.layout());
		expect(server.ptys.size).toBe(0);
		server.list = list;
		await after.tree.list(W);
		expect([...server.ptys.keys()]).toEqual([pane]);
	});

	it("a pane that ends after the first reading only leaves", async () => {
		const { server, tree, layout, ended } = setup();
		const first = await started(tree);
		server.end(first);
		await tree.list(W);
		expect(layout()).toBeUndefined();
		expect(ended()).toBeUndefined();
	});
});

/** A kind in memory: its pages, what it made and ended, what it refuses. */
function kind(
	of: PageKindPort["of"],
	options: {
		readonly makes?: boolean;
		readonly refuse?: string;
	} = {},
) {
	const pages = new Map<PageName, PageEntry>();
	const ended: PageName[] = [];
	let made = 0;
	const port: PageKindPort = {
		of,
		pages: async () => [...pages.values()],
		...(options.makes === true
			? {
					make: async () => {
						const id = `${of}-${String(++made)}`;
						pages.set(id, { id, label: `${of} ${String(made)}` });
						return id;
					},
				}
			: {}),
		refusal: () =>
			options.refuse === undefined
				? undefined
				: { said: options.refuse, shown: options.refuse },
		end: async (_w, page) => {
			pages.delete(page);
			ended.push(page);
		},
	};
	return { port, pages, ended };
}

describe("every kind of page, through its port", () => {
	it("a page not owned by its pane: shown again where asked, live there, the old pane dimmed; closing a pane leaves it alive and listed", async () => {
		const browser = kind("browser");
		browser.pages.set(aBrowserTabId(1), {
			id: aBrowserTabId(1),
			label: "docs",
		});
		const { tree, labels } = setup(undefined, undefined, [browser.port]);
		const first = await started(tree);
		const a = await tree.split(W, first, "right", {
			focus: true,
			what: { kind: "existing", of: "browser", page: aBrowserTabId(1) },
		});
		const b = await tree.newTab(W, {
			focus: true,
			what: { kind: "existing", of: "browser", page: aBrowserTabId(1) },
		});
		const panes = (await tree.list(W))!;
		expect(
			panes.map((pane) => [pane.id, pane.of, pane.page, pane.drawnAt]),
		).toEqual([
			[first, "terminal", first, undefined],
			[a, "browser", aBrowserTabId(1), b],
			[b, "browser", aBrowserTabId(1), undefined],
		]);
		expect(labels()[a]).toBe("docs");
		// Focusing the dimmed pane takes the rendering back.
		await tree.focus(W, a);
		expect(
			(await tree.list(W))!.find((pane) => pane.id === a)!.drawnAt,
		).toBeUndefined();
		// Closing both panes ends nothing: it stays the Workspace's, listed.
		await tree.close(W, [a, b], false);
		expect(browser.ended).toEqual([]);
		expect(await tree.kinds.showable(W)).toEqual([
			{ of: "browser", page: aBrowserTabId(1), label: "docs" },
		]);
		// The thing closed: its panes go at the next reading.
		const c = await tree.newTab(W, {
			focus: true,
			what: { kind: "existing", of: "browser", page: aBrowserTabId(1) },
		});
		browser.pages.delete(aBrowserTabId(1));
		expect((await tree.list(W))!.map((pane) => pane.id)).not.toContain(c);
	});

	it("a page owned by its pane: made for it, never shown twice, taken in as a tab when the tree does not hold it, ended when its pane closes", async () => {
		const agents = kind("agent", { makes: true });
		agents.pages.set(anAgentId("ag-cli"), {
			id: anAgentId("ag-cli"),
			label: "started from the CLI",
		});
		const { server, tree, layout } = setup(undefined, undefined, [agents.port]);
		// Nothing laid out yet: the Agent is taken in as the first tab, and
		// no shell is started beside it.
		const first = (await tree.ensure(W))!;
		expect((await tree.list(W))!).toMatchObject([
			{ id: first, of: "agent", page: anAgentId(anAgentId("ag-cli")), tab: 0 },
		]);
		expect(server.ptys.size).toBe(0);
		expect(tree.kinds.makeable()).toEqual(["terminal", "agent"]);
		const made = await tree.split(W, first, "down", {
			focus: true,
			what: { kind: "new", of: "agent" },
		});
		expect((await tree.list(W))!.find((pane) => pane.id === made)!.page).toBe(
			"agent-1",
		);
		await expect(
			tree.newTab(W, {
				focus: true,
				what: {
					kind: "existing",
					of: "agent",
					page: anAgentId(anAgentId("ag-cli")),
				},
			}),
		).rejects.toThrow(/2 か所には表示しません/u);
		await tree.close(W, [made], false);
		expect(agents.ended).toEqual(["agent-1"]);
		expect(panesIn(layout()!).map((one) => one.id)).not.toContain(made);
	});
});

describe("a page whose name the app model holds", () => {
	it("is listed by the name it has now, and is not named again in the labels", async () => {
		let name = "Codex";
		const agents = kind("agent");
		agents.pages.set("ag-1", { id: "ag-1", label: name });
		const { tree, labels } = setup(undefined, undefined, [
			{ ...agents.port, nameOf: () => name },
		]);
		const first = await started(tree);
		const placed = await tree.show(W, "agent", "ag-1");
		expect(placed).not.toBe(first);
		await tree.list(W);
		name = "Investigator";
		expect(tree.known(W)!.find((pane) => pane.id === placed)!.label).toBe(
			"Investigator",
		);
		expect(labels()).not.toHaveProperty(placed);
	});
});

describe("a page drawn as other than its kind", () => {
	it("is said with the labels, and no more once it is drawn as its kind", async () => {
		const editor = kind("editor");
		editor.pages.set("w1", { id: "w1", label: "ファイルツリー" });
		let isTree = true;
		const { tree, looks } = setup(undefined, undefined, [
			{ ...editor.port, lookOf: () => (isTree ? "fileTree" : undefined) },
		]);
		await started(tree);
		await tree.show(W, "editor", "w1");
		await tree.list(W);
		expect(Object.values(looks())).toEqual(["fileTree"]);
		// A file opened in the same window.
		isTree = false;
		editor.pages.set("w1", { id: "w1", label: "a.ts" });
		await tree.list(W);
		expect(looks()).toEqual({});
	});
});

describe("show: a page opened where the person is", () => {
	it("panes it right of the focused pane, focuses the pane it has, takes a dimmed one live, and refuses one there is none of", async () => {
		const pages = kind("page");
		pages.pages.set("me/pager", { id: "me/pager", label: "Pager" });
		const { tree, labels } = setup(undefined, undefined, [pages.port]);
		const first = await started(tree);
		const placed = await tree.show(W, "page", "me/pager");
		const panes = (await tree.list(W))!;
		expect(panes.map((pane) => [pane.id, pane.of, pane.page])).toEqual([
			[first, "terminal", first],
			[placed, "page", "me/pager"],
		]);
		expect(panes.find((pane) => pane.id === placed)!.active).toBe(true);
		expect(labels()[placed]).toBe("Pager");
		// Shown again from elsewhere: the pane it has, focused; nothing new.
		await tree.focus(W, first);
		expect(await tree.show(W, "page", "me/pager")).toBe(placed);
		expect((await tree.list(W))!).toHaveLength(2);
		// Its live rendering elsewhere: the pane it had takes it back.
		const other = await tree.newTab(W, {
			focus: true,
			what: { kind: "existing", of: "page", page: "me/pager" },
		});
		expect(
			(await tree.list(W))!.find((pane) => pane.id === placed)!.drawnAt,
		).toBe(other);
		expect(await tree.show(W, "page", "me/pager")).toBe(other);
		await expect(tree.show(W, "page", "me/gone")).rejects.toThrow(
			"このワークスペースにページ me/gone はありません。",
		);
	});

	it("a kind whose panes are views (a browser view): a page no pane shows goes into the tab's view, a second view is only made by a split, and a view whose page ended shows another", async () => {
		const browser = kind("browser");
		for (const id of ["1", "2", "3"])
			browser.pages.set(id, { id, label: `web ${id}` });
		const { labels, tree } = setup(undefined, undefined, [browser.port]);
		const first = await started(tree);
		// No view in the tab: one is made, right of the focused pane.
		const view = await tree.show(W, "browser", "1");
		expect(view).not.toBe(first);
		// Another web tab: into the same view, not a new pane.
		expect(await tree.show(W, "browser", "2", { focus: false })).toBe(view);
		const browsers = async () =>
			(await tree.list(W))!
				.filter((pane) => pane.of === "browser")
				.map((pane) => [pane.id, pane.page]);
		expect(await browsers()).toEqual([[view, "2"]]);
		// The strip's press: the view shows the one named.
		await tree.retarget(W, view, "1");
		// Its tab is called what it shows now, before the next reading.
		expect(labels()[view]).toBe(browser.pages.get("1")?.label);
		expect(await browsers()).toEqual([[view, "1"]]);
		await expect(tree.retarget(W, view, "9")).rejects.toThrow();
		// Its web tab closed: the view stays and shows another.
		browser.pages.delete("1");
		const [[still, now]] = (await browsers()) as [[PageId, PageName]];
		expect(still).toBe(view);
		expect(["2", "3"]).toContain(now);
		// The last web tab closed: the view goes.
		browser.pages.clear();
		expect(await browsers()).toEqual([]);
	});

	// A link opened from the Orchestrator into a Workspace whose
	// browser has a view already. The decision reads the tree and the web
	// tabs the kind lists — a kept tab still coming back, or one behind the
	// view's, is listed like any — never whether its page is made.
	it("a web tab not drawn yet (kept from the last run, or behind the view's) goes to the pane that shows it or the view on screen, never a second view", async () => {
		const browser = kind("browser");
		for (const id of ["1", "2", "3"])
			browser.pages.set(id, { id, label: `web ${id}` });
		const { tree, layout } = setup(undefined, undefined, [browser.port]);
		await started(tree);
		const view = await tree.show(W, "browser", "1");
		const views = () =>
			allPanes(layout()!)
				.filter((pane) => pane.of === "browser")
				.map((pane) => [pane.id, pane.page]);
		// The view shows "1"; "2" is a tab of the strip no pane shows.
		expect(await tree.show(W, "browser", "2")).toBe(view);
		expect(views()).toEqual([[view, "2"]]);
		// The person is on another layout tab, with no view in it.
		await tree.newTab(W, {
			focus: true,
			what: { kind: "new", of: "terminal", terminal: SHELL },
		});
		expect(layout()!.active).toBe(1);
		// The web tab the view in the other layout tab shows: that view, its
		// tab brought on screen; nothing new.
		expect(await tree.show(W, "browser", "2")).toBe(view);
		expect(layout()!.active).toBe(0);
		expect(views()).toEqual([[view, "2"]]);
		// Back on the tab with no view: a web tab no pane shows is split in
		// (the rule's step 3), and only then is there a second view.
		await tree.selectTab(W, 1);
		const second = await tree.show(W, "browser", "3");
		expect(second).not.toBe(view);
		expect(layout()!.active).toBe(1);
		expect(views()).toEqual([
			[view, "2"],
			[second, "3"],
		]);
		// A web tab the browser does not list is refused, never split in.
		await expect(tree.show(W, "browser", "9")).rejects.toThrow();
		expect(views()).toHaveLength(2);
	});

	it("shown beside a pane: right of it, in its tab, without the keyboard", async () => {
		const pages = kind("page");
		pages.pages.set("me/pager", { id: "me/pager", label: "Pager" });
		const { tree } = setup(undefined, undefined, [pages.port]);
		const first = await started(tree);
		const other = await tree.newTab(W, {
			focus: true,
			what: { kind: "new", of: "terminal", terminal: SHELL },
		});
		const placed = await tree.show(W, "page", "me/pager", {
			focus: false,
			beside: first,
		});
		const panes = (await tree.list(W))!;
		expect(panes.find((pane) => pane.id === placed)!.tab).toBe(
			panes.find((pane) => pane.id === first)!.tab,
		);
		expect(panes.find((pane) => pane.id === other)!.active).toBe(true);
	});

	it("in a tab of its own when asked so and no pane shows it, else at the pane that does, whichever tab it is in", async () => {
		const groups = kind("group");
		groups.pages.set("group", { id: "group", label: "グループ" });
		const { tree, layout } = setup(undefined, undefined, [groups.port]);
		const first = await started(tree);
		const open = () =>
			tree.show(W, "group", "group", { focus: true, ownTab: true });
		// Asked twice at once: one tab, not two.
		const [placed, again] = await Promise.all([open(), open()]);
		expect(again).toBe(placed);
		expect(
			(await tree.list(W))!.map((pane) => [pane.id, pane.of, pane.tab]),
		).toEqual([
			[first, "terminal", 0],
			[placed, "group", 1],
		]);
		expect(layout()!.active).toBe(1);
		// From another tab: its pane's tab comes on screen, nothing is made.
		await tree.selectTab(W, 0);
		expect(await open()).toBe(placed);
		expect(layout()!.active).toBe(1);
		expect((await tree.list(W))!).toHaveLength(2);
	});

	it("starts the tree with it when nothing is laid out", async () => {
		const pages = kind("page");
		pages.pages.set("me/pager", { id: "me/pager", label: "Pager" });
		const { tree, server } = setup(undefined, undefined, [pages.port]);
		const placed = await tree.show(W, "page", "me/pager");
		expect((await tree.list(W))!).toMatchObject([
			{ id: placed, of: "page", page: "me/pager", tab: 0 },
		]);
		expect(server.ptys.size).toBe(0);
	});
});

describe("a Workspace starts with nothing", () => {
	it("a page that comes first is alone in it, and its last pane closed leaves it empty when seen again", async () => {
		const agents = kind("agent", { makes: true });
		const { tree, server, layout } = setup(undefined, undefined, [agents.port]);
		await tree.shown(W, { cols: 80, rows: 24 });
		agents.pages.set(anAgentId("ag-cli"), {
			id: anAgentId("ag-cli"),
			label: "Agent",
		});
		const placed = await tree.show(W, "agent", anAgentId("ag-cli"));
		expect((await tree.list(W))!.map((one) => one.of)).toEqual(["agent"]);
		expect(server.ptys.size).toBe(0);
		await tree.close(W, [placed], true);
		await tree.shown(W, { cols: 80, rows: 24 });
		expect(layout()).toBeUndefined();
		expect(server.ptys.size).toBe(0);
	});
});

describe("a close, one rule for every kind", () => {
	it("a terminal with a program in front of its shell refuses, saying what runs; its idle shell and an ended program close at once", async () => {
		const { server, tree } = setup();
		const first = await started(tree);
		const busy = await tree.newTab(W, {
			focus: true,
			what: { kind: "new", of: "terminal", terminal: SHELL },
		});
		server.front(busy, "vim");
		await expect(tree.close(W, [busy], false)).rejects.toThrow(
			/vim is running in it.*--force closes it anyway/u,
		);
		expect(server.ptys.has(busy)).toBe(true);
		server.front(busy, "bash", { argv: "/bin/bash ./deploy.sh" });
		await expect(tree.close(W, [busy], false)).rejects.toThrow(
			/deploy\.sh is running in it/u,
		);
		// A shell started inside its shell is at a prompt too.
		server.front(busy, "bash", { argv: "bash -i", stopped: "vim a.ts" });
		await expect(tree.close(W, [busy], false)).rejects.toThrow(
			/vim a\.ts is stopped in it/u,
		);
		server.front(busy, "bash", { argv: "bash -i" });
		await tree.close(W, [busy], false);
		expect(server.ptys.has(busy)).toBe(false);
		// A command's pane has no shell of its own: it refuses while it runs.
		const job = await tree.newTab(W, {
			focus: true,
			what: {
				kind: "new",
				of: "terminal",
				terminal: { command: ["make"], keep: true },
			},
		});
		await expect(tree.close(W, [job], false)).rejects.toThrow(
			/make is running/u,
		);
		expect(first).toBeDefined();
	});

	it("closes all or none: every refuser is named in one error, and --force closes them all", async () => {
		const agents = kind("agent", {
			makes: true,
			refuse: "a turn is in progress",
		});
		const { server, tree } = setup(undefined, undefined, [agents.port]);
		const first = await started(tree);
		const agent = await tree.split(W, first, "right", {
			focus: true,
			what: { kind: "new", of: "agent" },
		});
		const busy = await tree.split(W, first, "down", {
			focus: true,
			what: { kind: "new", of: "terminal", terminal: SHELL },
		});
		server.front(busy, "cargo");
		const refused = await tree
			.close(W, [first, agent, busy], false)
			.catch((failure: unknown) => failure);
		expect(refused).toBeInstanceOf(EndRefused);
		expect((refused as EndRefused).refusals.map((one) => one.pane)).toEqual([
			agent,
			busy,
		]);
		// None closed: not even the idle shell.
		expect(server.ptys.has(first)).toBe(true);
		expect(agents.ended).toEqual([]);
		await tree.close(W, [first, agent, busy], true);
		expect(server.ptys.size).toBe(0);
		expect(agents.ended).toEqual(["agent-1"]);
	});
});

describe("a pane holds a stack: something opened over a pane", () => {
	it("an Editor window over a terminal: the terminal keeps running under it, is not taken in as a stray, and comes back when the window ends", async () => {
		const editors = kind("editor", { makes: true });
		const { server, tree, layout } = setup(undefined, undefined, [
			editors.port,
		]);
		const first = await started(tree);
		const window = await tree.push(W, first, { kind: "new", of: "editor" });
		const shown = await tree.list(W);
		expect(shown?.map((one) => [one.id, one.of, one.active])).toEqual([
			[window, "editor", true],
		]);
		expect(server.ptys.has(first)).toBe(true);
		expect(layout()?.tabs).toHaveLength(1);
		expect(await tree.holder(W, "terminal", (page) => page.id === first)).toBe(
			window,
		);
		// Held, both: what a record kept by a pane's id is kept for.
		expect([...tree.held(W)].sort()).toEqual([first, window].sort());
		// The window ended by itself (`:q` reaches the tree as a close of its
		// top; a window gone from the Editor's own list reads the same).
		editors.pages.clear();
		const back = await tree.list(W);
		expect(back?.map((one) => [one.id, one.of, one.active])).toEqual([
			[first, "terminal", true],
		]);
		expect(tree.held(W)).toEqual([first]);
		expect(tree.held(aWorkspaceId("no such workspace"))).toEqual([]);
	});

	it("whether the Workspace has a page is read while a request of its is under way", async () => {
		const editors = kind("editor", { makes: true });
		const made = Promise.withResolvers<string>();
		const { tree } = setup(undefined, undefined, [
			{ ...editors.port, make: () => made.promise },
		]);
		const first = await started(tree);
		const window = tree.push(W, first, { kind: "new", of: "editor" });
		expect(tree.busy(W)).toBe(true);
		expect(await tree.has(W, "terminal", (page) => page.id === first)).toBe(
			true,
		);
		expect(await tree.has(W, "terminal", () => false)).toBe(false);
		expect(tree.busy(W)).toBe(true);
		editors.pages.set("editor-1", { id: "editor-1", label: "editor 1" });
		made.resolve("editor-1");
		await window;
	});

	it("close --top ends only what the pane shows; a close of the pane ends everything it holds, all or none", async () => {
		const editors = kind("editor", { makes: true });
		const { server, tree } = setup(undefined, undefined, [editors.port]);
		const first = await started(tree);
		const window = await tree.push(W, first, { kind: "new", of: "editor" });
		await tree.close(W, [window], false, true);
		expect(editors.ended).toEqual(["editor-1"]);
		expect(server.ptys.has(first)).toBe(true);
		expect((await tree.list(W))?.map((one) => one.id)).toEqual([first]);

		// Again, and now the terminal under it runs something: the whole
		// pane refuses, naming the pane the person sees, and nothing ends.
		const again = await tree.push(W, first, { kind: "new", of: "editor" });
		server.front(first, "git");
		const refused = await tree
			.close(W, [again], false)
			.catch((failure: unknown) => failure);
		expect(refused).toBeInstanceOf(EndRefused);
		expect((refused as EndRefused).refusals.map((one) => one.pane)).toEqual([
			again,
		]);
		expect(editors.ended).toEqual(["editor-1"]);
		await tree.close(W, [again], true);
		expect(editors.ended).toEqual(["editor-1", "editor-2"]);
		expect(server.ptys.has(first)).toBe(false);
		expect(await tree.list(W)).toBeUndefined();
	});

	it("a page that does not end is said, and keeps no other of the close from ending", async () => {
		const editors = kind("editor", { makes: true });
		const { server, tree } = setup(undefined, undefined, [
			{
				...editors.port,
				end: () => Promise.reject(new Error("the editor did not end")),
			},
		]);
		const first = await started(tree);
		const window = await tree.push(W, first, { kind: "new", of: "editor" });
		await expect(tree.close(W, [window], true)).rejects.toThrow(
			"the editor did not end",
		);
		expect(server.ptys.has(first)).toBe(false);
	});

	it("a terminal that ends under a window leaves the window in its pane", async () => {
		const editors = kind("editor", { makes: true });
		const { server, tree } = setup(undefined, undefined, [editors.port]);
		const first = await started(tree);
		const window = await tree.push(W, first, { kind: "new", of: "editor" });
		await server.kill(first);
		expect((await tree.list(W))?.map((one) => one.id)).toEqual([window]);
		await tree.close(W, [window], false, true);
		expect(await tree.list(W)).toBeUndefined();
	});
});

/**
 * A PTY server whose spawn and kill wait until they are let go, as a
 * backend's round trips do, and which counts its listings.
 */
class SlowPtyServer extends FakePtyServer {
	holding = false;
	refuses: Error | undefined;
	listings = 0;
	private readonly held: (() => void)[] = [];
	private async turn(): Promise<void> {
		if (this.holding)
			await new Promise<void>((resolve) => {
				this.held.push(resolve);
			});
	}
	letGo(): void {
		this.holding = false;
		for (const resolve of this.held.splice(0)) resolve();
	}
	override async spawn(spec: Parameters<FakePtyServer["spawn"]>[0]) {
		await this.turn();
		if (this.refuses !== undefined) throw this.refuses;
		await super.spawn(spec);
	}
	override async kill(id: string) {
		await this.turn();
		await super.kill(id);
	}
	override async list() {
		this.listings += 1;
		return super.list();
	}
}

describe("a key is answered before the backend is", () => {
	it("lays a new terminal's pane out at once, makes its PTY after, and has what draws it wait", async () => {
		const server = new SlowPtyServer();
		const { tree, layout } = setup(server);
		const first = await started(tree);
		server.holding = true;
		const what = { kind: "new", of: "terminal", terminal: SHELL } as const;
		const splitting = tree.split(W, first, "right", {
			focus: true,
			what,
			fresh: () => what,
		});
		await nextMoment();
		// The pane is in the tree, with the keyboard; its PTY is not made yet,
		// and a reading meanwhile (`fresh`) did not take it for one that ended.
		const made = paneIdsOf(layout()!.tabs[0]!.root).find((id) => id !== first)!;
		expect(made).toBeDefined();
		expect(layout()!.tabs[0]!.focused).toBe(made);
		expect(server.ptys.has(made)).toBe(false);
		let here: boolean | undefined;
		void tree.made(W, "terminal", made).then((answer) => {
			here = answer;
		});
		await nextMoment();
		expect(here).toBeUndefined();
		server.letGo();
		expect(await splitting).toBe(made);
		await nextMoment();
		// Made here and not drawn yet: said once, to its first view.
		expect(here).toBe(true);
		expect(await tree.made(W, "terminal", made)).toBe(false);
		expect(server.ptys.get(made)!.spec.size).toEqual({ cols: 50, rows: 40 });
		// Nothing waits for a page that is not being made.
		await tree.made(W, "terminal", first);
	});

	it("takes the pane out again when its PTY could not be made, and says the failure", async () => {
		const server = new SlowPtyServer();
		const { tree, layout } = setup(server);
		const first = await started(tree);
		server.holding = true;
		server.refuses = new Error("no more ptys");
		const tab = tree.newTab(W, {
			focus: true,
			what: { kind: "new", of: "terminal", terminal: SHELL },
		});
		await nextMoment();
		expect(layout()!.tabs).toHaveLength(2);
		const made = layout()!.tabs[1]!.focused;
		server.letGo();
		await expect(tab).rejects.toThrow("no more ptys");
		expect(panesIn(layout()!)).toEqual([{ id: first, tab: 0 }]);
		// Never made: its view is told nothing, and asks the server.
		expect(await tree.made(W, "terminal", made)).toBe(false);
	});

	it("takes closed panes out of the tree before their pages have ended", async () => {
		const server = new SlowPtyServer();
		const { tree, layout } = setup(server);
		const first = await started(tree);
		const other = await tree.split(W, first, "right", {
			focus: true,
			what: { kind: "new", of: "terminal", terminal: SHELL },
		});
		server.holding = true;
		const closing = tree.close(W, [other], false);
		await nextMoment();
		expect(panesIn(layout()!)).toEqual([{ id: first, tab: 0 }]);
		expect(server.ptys.has(other)).toBe(true);
		server.letGo();
		await closing;
		expect(server.ptys.has(other)).toBe(false);
	});

	it("reads only the kinds whose pages a close ends: none of the terminals for an editor's pane", async () => {
		const server = new SlowPtyServer();
		const editor = kind("editor", { makes: true });
		const { tree, layout } = setup(server, undefined, [editor.port]);
		const first = await started(tree);
		const files = await tree.split(W, first, "left", {
			focus: true,
			what: { kind: "new", of: "editor" },
		});
		const before = server.listings;
		await tree.close(W, [files], false);
		expect(server.listings).toBe(before);
		expect(editor.ended).toEqual(["editor-1"]);
		expect(panesIn(layout()!)).toEqual([{ id: first, tab: 0 }]);
	});

	it("reads only its pane of origin's kind before a new page is made: no listing of the terminals for a split of an editor's pane", async () => {
		const server = new SlowPtyServer();
		const editor = kind("editor", { makes: true });
		const { tree } = setup(server, undefined, [editor.port]);
		const first = await started(tree);
		const files = await tree.split(W, first, "left", {
			focus: true,
			what: { kind: "new", of: "editor" },
		});
		const what = { kind: "new", of: "terminal", terminal: SHELL } as const;
		const before = server.listings;
		let read: readonly string[] | undefined;
		await tree.split(W, files, "down", {
			focus: true,
			what,
			fresh: (panes) => {
				read = panes.map((one) => one.id);
				return what;
			},
		});
		expect(server.listings).toBe(before);
		expect(read).toEqual([files]);
	});

	it("says the panes as the tree has them without reading the pages, once they were read", async () => {
		const server = new SlowPtyServer();
		const { tree } = setup(server);
		expect(tree.known(W)).toBeUndefined();
		const first = await started(tree);
		await tree.list(W);
		const other = await tree.split(W, first, "right", {
			focus: false,
			what: { kind: "new", of: "terminal", terminal: SHELL },
		});
		const before = server.listings;
		// The pane made since the last reading is a pane all the same, with
		// nothing known of its page yet.
		const known = tree.known(W)!;
		expect(known.map((one) => [one.id, one.active])).toEqual([
			[first, true],
			[other, false],
		]);
		expect(known[0]!.program?.cwd).toBe("/work/alpha");
		expect(known[1]!.program).toBeUndefined();
		expect(server.listings).toBe(before);
	});
});

describe("a page shown and put back", () => {
	const pane = (id: PageId, of: "agent" | "group") => ({
		root: { kind: "pane", id, of } as const,
		focused: id,
	});
	const was: WorkspaceLayout = {
		tabs: [pane(aPageId("b"), "agent"), pane(aPageId("a"), "agent")],
		active: 1,
	};
	const shown: WorkspaceLayout = {
		tabs: [...was.tabs, pane(aPageId("g"), "group")],
		active: 2,
	};

	it("leaves the tree exactly as it was before", async () => {
		const { tree, layout } = setup(undefined, shown);
		await tree.putBack(W, shown, was);
		expect(layout()).toBe(was);
	});

	it("takes only its pane once the tree has moved, and the keys go back where they were", async () => {
		const moved = {
			...shown,
			tabs: [shown.tabs[1]!, shown.tabs[0]!, shown.tabs[2]!],
		};
		const { tree, layout } = setup(undefined, moved);
		await tree.putBack(W, shown, was);
		expect(layout()?.tabs.map((tab) => tab.focused)).toEqual(["a", "b"]);
		expect(layout()?.active).toBe(0);
	});

	it("leaves the keys where the person has put them since", async () => {
		const { tree, layout } = setup(undefined, { ...shown, active: 0 });
		await tree.putBack(W, shown, was);
		expect(layout()).toEqual({ ...was, active: 0 });
	});
});
