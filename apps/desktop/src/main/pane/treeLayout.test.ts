import { nextMoment } from "../../model/waiting.testKit.js";
import {
	mintId,
	type PageId,
	type PaneId,
	type PtyId,
	type WorkspaceId,
} from "../../model/ids.js";
import { aPtySpec } from "../pty/ptyServer.testKit.js";
import {
	anAgentId,
	anExtension,
	aPaneId,
	aPtyId,
	aWorkspaceId,
} from "../../model/ids.testKit.js";
import {
	aNewPane,
	laidWith,
	pageOfPane,
	paneIdsByTab,
	placeOnScreen,
	ptyOfPane,
	tabIn,
} from "../../model/layout.testKit.js";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	allPanes,
	held,
	paneIds,
	type WorkspaceLayout,
} from "../../model/layoutShape.js";
import {
	newTab,
	single,
	split,
	withLockedTab,
	zoom,
} from "../../model/layoutTree.js";
import {
	isPageOf,
	type Page,
	type PageKind,
	type PageOf,
} from "../../model/page.js";
import {
	newPage,
	NO_PAGES,
	pageIn,
	pagesById,
	type WorkspacePages,
} from "../../model/workspacePages.js";
import { pageLabel } from "../../model/pageLabel.js";
import type { PageFaces } from "../../model/tabNames.js";
import { FakePtyServer } from "../pty/fakePtyServer.testKit.js";
import type { AdoptedTab } from "../pty/ptyServer.js";
import { takeIn } from "./pageAgreement.js";
import {
	type AnyPageKindPort,
	EndRefused,
	type NewTerminal,
	type PageEntry,
	type PageKindPort,
	type PaneWhat,
} from "./ports.js";
import { endWorkspaceTerminals, terminalPages } from "./terminalPages.js";
import { TerminalNames } from "./terminalNames.js";
import { TerminalPlaces } from "./terminalPlaces.js";
import { TreeLayout } from "./treeLayout.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const W = aWorkspaceId("11111111-1111-4111-8111-111111111111");
const CONTAINER_TERMINAL = {
	docker: "docker",
	containerId: "c1",
	mark: "m1",
};
const SHELL = { command: [], keep: false };
const newTerminal = (terminal: NewTerminal): PaneWhat => ({
	kind: "new",
	start: { kind: "terminal", terminal },
});
const NEW_SHELL = newTerminal(SHELL);
const NEW_EDITOR: PaneWhat = {
	kind: "new",
	start: { kind: "editor", editor: {} },
};
const NEW_AGENT: PaneWhat = {
	kind: "new",
	start: { kind: "agent", agent: {} },
};

function setup(
	server = new FakePtyServer(),
	start: WorkspacePages = NO_PAGES,
	more: readonly AnyPageKindPort[] = [],
	opened = true,
	places = new TerminalPlaces(join(makeTempDir("places-"), "places.json")),
	started: () => Promise<unknown> = () => Promise.resolve(),
) {
	let pages = start;
	let faces: PageFaces = {};
	let ended: string | undefined;
	const told: string[] = [];
	const notAnew: unknown[] = [];
	const takenIn: PageId[] = [];
	const published: PageFaces[] = [];
	/** What each pane was called as each layout was set. */
	const drawn: (readonly (string | undefined)[])[] = [];
	const tree = new TreeLayout(
		{
			started,
			pages: (workspaceId) => (workspaceId === W ? pages : NO_PAGES),
			opened: () => opened,
			setPages: (_w, next, why) => {
				pages = next;
				ended = next.layout === undefined ? why : undefined;
				drawn.push(
					allPanes(next.layout).map((one) => faces[one.pageId]?.label),
				);
			},
			faces: () => faces,
			setFaces: (_w, next) => {
				faces = next;
				published.push(next);
			},
			takenIn: (_w, page) => takenIn.push(page.id),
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
	const pageAt = (id: PaneId): Page => {
		const page = pageIn(pages, id);
		if (page === undefined) throw new Error(`no pane ${id}`);
		return page;
	};
	return {
		server,
		tree,
		pages: () => pages,
		layout: () => pages.layout,
		/** What the pane shows now. */
		pageAt,
		/** The PTY of the terminal the pane shows now. */
		ptyAt: (id: PaneId): PtyId => {
			const page = pageAt(id);
			if (!isPageOf(page, "terminal")) throw new Error(`no terminal in ${id}`);
			return page.content.ptyId;
		},
		/** The Workspace is closed: its layout goes with it. */
		close: () => {
			pages = NO_PAGES;
		},
		ended: () => ended,
		notAnew,
		takenIn,
		told,
		places,
		faces: () => faces,
		/** What each pane is called, by its id. */
		labels: () =>
			Object.fromEntries(
				allPanes(pages.layout).flatMap(({ id, pageId }) => {
					const label = faces[pageId]?.label;
					return label === undefined ? [] : [[id, label]];
				}),
			),
		published,
		drawn,
	};
}

/** A kind in memory: its pages, what it ended, what it refuses. */
function kind<K extends PageKind>(
	of: K,
	options: {
		/** What it makes on demand; absent: nothing. */
		readonly makes?: () => PageOf<K>;
		readonly refuse?: string;
	} = {},
) {
	const pages = new Map<PageId, PageEntry<K>>();
	const ended: PageId[] = [];
	const add = (page: PageOf<K>, label: string): PageOf<K> => {
		pages.set(page.id, { page, label });
		return page;
	};
	let made = 0;
	const { makes } = options;
	const port: PageKindPort<K> = {
		kind: of,
		pages: async () => [...pages.values()],
		...(makes === undefined
			? {}
			: {
					making: {
						kind: "made-first" as const,
						make: async () => {
							made += 1;
							return add(makes(), `${of} ${String(made)}`);
						},
					},
				}),
		refusal: () =>
			options.refuse === undefined
				? undefined
				: { said: options.refuse, shown: options.refuse },
		end: async (_w, page) => {
			pages.delete(page.id);
			ended.push(page.id);
		},
	};
	return { port, pages, ended, add };
}

const newEditor = () => newPage({ kind: "editor" });
const newAgent = () => newPage({ kind: "agent", agentId: mintId() });
const newBrowser = () => newPage({ kind: "browser" });
const pagerPage = () =>
	newPage({ kind: "extension", extension: anExtension("me/pager") });
/** Of a kind that makes Editor windows, or Agents, on demand. */
const editorKind = (refuse?: string) =>
	kind("editor", {
		makes: newEditor,
		...(refuse === undefined ? {} : { refuse }),
	});
const agentKind = (refuse?: string) =>
	kind("agent", {
		makes: newAgent,
		...(refuse === undefined ? {} : { refuse }),
	});

describe("before the pages can be asked for", () => {
	it("the panes that are there are gone to; what reads the pages waits, and holds nothing up", async () => {
		const server = new FakePtyServer();
		const before = setup(server);
		const one = await started(before.tree);
		const two = await before.tree.newTab(W, {
			focus: true,
			what: NEW_SHELL,
		});
		const programs = Promise.withResolvers<void>();
		const { tree, layout } = setup(
			server,
			before.pages(),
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
		expect(placeOnScreen(layout()!)).toBe(0);
		expect(read).toBe(false);
		programs.resolve();
		expect((await list)!.map((pane) => pane.id)).toEqual([one, two]);
	});
});

/**
 * The Workspace's first terminal, started as the person starts one: a
 * Workspace starts none by itself.
 */
async function started(tree: TreeLayout): Promise<PaneId> {
	return tree.newTab(W, { focus: true, what: NEW_SHELL });
}

describe("a new pane's name", () => {
	it("is a terminal's own before its PTY is there: the machine's shell and the folder it starts in", async () => {
		const { tree, drawn, labels, server } = setup();
		// The first on a machine: what its shell is has not been read yet.
		await started(tree);
		await tree.list(W);
		await tree.newTab(W, {
			focus: true,
			what: newTerminal({ ...SHELL, cwd: "/work/api" }),
		});
		expect(drawn.at(-1)).toEqual(["sh · alpha", "sh · api"]);
		await tree.newTab(W, {
			focus: true,
			what: newTerminal({ command: ["make", "watch"], keep: false }),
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
		const { tree, drawn } = setup(undefined, undefined, [
			kind("browser", { makes: newBrowser }).port,
		]);
		await tree.newTab(W, {
			focus: true,
			what: { kind: "new", start: { kind: "browser" } },
		});
		expect(drawn.at(-1)).toEqual(["browser 1"]);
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
		const agents: PageKindPort<"agent"> = {
			...kind("agent").port,
			pages: (workspaceId: WorkspaceId) => {
				asked.push(workspaceId);
				return Promise.resolve([]);
			},
		};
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
		const { server, tree, layout, ptyAt } = setup();
		const first = await started(tree);
		expect(await tree.ensure(W)).toBe(first);
		const spec = server.ptys.get(ptyAt(first))!.spec;
		expect(spec).toMatchObject({
			owner: { kind: "terminal" },
			workspaceId: W,
			root: "/work/alpha",
			size: { cols: 100, rows: 40 },
			keepAfterExit: false,
		});
		expect(spec.command).toBeUndefined();
		expect(paneIdsByTab(layout()!)).toEqual([[first]]);
	});

	it("opens a tab for a command with its variables and its title", async () => {
		const { server, tree, layout, ptyAt } = setup();
		const first = await started(tree);
		const id = await tree.newTab(W, {
			focus: true,
			what: newTerminal({
				command: ["docker", "exec", "-it", "box", "bash"],
				env: { DOCKER_HOST: "unix:///run/d.sock" },
				keep: false,
				title: "container box",
			}),
		});
		expect(server.ptys.get(ptyAt(id))!.spec).toMatchObject({
			command: {
				file: "docker",
				args: ["exec", "-it", "box", "bash"],
				env: { DOCKER_HOST: "unix:///run/d.sock" },
			},
			title: "container box",
		});
		expect(placeOnScreen(layout()!)).toBe(1);
		expect(paneIdsByTab(layout()!)).toEqual([[first], [id]]);
	});

	it("tells a new pane's page once the layout holds it and before its program starts (LaidOut)", async () => {
		const { server, tree, layout, pageAt } = setup();
		const told: { pageId: PageId; held: boolean; started: boolean }[] = [];
		const laid = (page: Page) => {
			told.push({
				pageId: page.id,
				held: held(layout()).includes(page.id),
				started:
					isPageOf(page, "terminal") && server.ptys.has(page.content.ptyId),
			});
		};
		const what = NEW_SHELL;
		const first = await tree.newTab(W, { focus: true, what, laid });
		const second = await tree.split(W, first, "right", {
			focus: true,
			what,
			laid,
		});
		expect(told).toEqual([
			{ pageId: pageAt(first).id, held: true, started: false },
			{ pageId: pageAt(second).id, held: true, started: false },
		]);
	});

	it("a terminal in the container: its shell run from the machine, marked, and a terminal opened from it starts there too", async () => {
		const { server, tree, ptyAt } = setup();
		await started(tree);
		// As a window on a container file asks for it (`PaneContext`).
		const id = await tree.newTab(W, {
			focus: true,
			what: newTerminal({
				command: [],
				keep: false,
				container: true,
				cwd: "/workspace/src",
			}),
		});
		expect(server.ptys.get(ptyAt(id))!.spec).toMatchObject({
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
		expect(tree.kinds.same(W, pane, false)).toEqual(
			newTerminal({ command: [], keep: false, container: true }),
		);
		// A machine's terminal: its folder, on the machine.
		const first = (await tree.list(W))!.find((one) => one.id !== id)!;
		expect(tree.kinds.context(W, first)).toEqual({ cwd: "/work/alpha" });
	});

	it("spawns a split's PTY at the size of its pane", async () => {
		const { server, tree, ptyAt } = setup();
		const first = await started(tree);
		const id = await tree.split(W, first, "right", {
			size: { kind: "cells", cells: 30 },
			focus: true,
			what: newTerminal({
				command: ["htop", "-d", "5"],
				cwd: "/tmp",
				keep: true,
			}),
		});
		expect(server.ptys.get(ptyAt(id))!.spec).toMatchObject({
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
			what: newTerminal({ command: ["htop"], keep: false }),
		});
		server.show(before.ptyAt(second), "", "htop - load");
		// DevHub again: the tree from the state file, nothing drawn yet.
		const { tree, labels, published, ptyAt } = setup(server, before.pages());
		await tree.list(W);
		expect(labels()).toEqual({
			[first]: "sh · alpha",
			[second]: "htop - load",
		});
		const count = published.length;
		tree.relabel(
			[W],
			ptyAt(first),
			pageLabel({ title: "", command: "vim", cwd: "/w/devhub" }),
		);
		expect(labels()[first]).toBe("vim · devhub");
		// The same facts again say nothing new.
		tree.relabel(
			[W],
			ptyAt(first),
			pageLabel({ title: "", command: "vim", cwd: "/w/devhub" }),
		);
		expect(published.length).toBe(count + 1);
		// Another Workspace's PTY is not this one's to call.
		tree.relabel([W], aPtyId("rother001"), "x");
		expect(published.length).toBe(count + 1);
	});

	it("drops a pane whose PTY is gone and takes in a PTY it did not hold", async () => {
		const { server, tree, layout, ptyAt, takenIn } = setup();
		const first = await started(tree);
		const second = await tree.split(W, first, "down", {
			focus: false,
			what: NEW_SHELL,
		});
		server.end(ptyAt(second));
		await server.spawn(
			aPtySpec({
				id: aPtyId("rstray001"),
				owner: { kind: "terminal" },
				workspaceId: W,
				root: "/",
			}),
		);
		// Another Workspace's PTY, and an Agent's: neither is this tree's.
		await server.spawn(
			aPtySpec({
				id: aPtyId("rother001"),
				owner: { kind: "terminal" },
				workspaceId: aWorkspaceId("22222222-2222-4222-8222-222222222222"),
				root: "/",
			}),
		);
		const panes = (await tree.list(W))!;
		expect(panes).toHaveLength(2);
		const [, stray] = panes;
		expect(paneIdsByTab(layout()!)).toEqual([[first], [stray!.id]]);
		expect(ptyAt(stray!.id)).toBe("rstray001");
		// Who has used it is not known.
		expect(takenIn).toEqual([stray!.page.id]);
	});

	it("has no terminal once its last pane ends, and none is made by reading", async () => {
		const { server, tree, layout, ptyAt } = setup();
		const first = await started(tree);
		server.end(ptyAt(first));
		expect(await tree.list(W)).toBeUndefined();
		expect(layout()).toBeUndefined();
		expect(server.ptys.size).toBe(0);
	});

	it("takes out a pane the stream says ended, in whichever Workspace holds it", async () => {
		const setupServer = setup();
		const { tree, layout, ptyAt } = setupServer;
		const first = await started(tree);
		const second = await tree.newTab(W, {
			focus: true,
			what: NEW_SHELL,
		});
		const { server } = setupServer;
		server.end(ptyAt(second));
		tree.exited(
			[aWorkspaceId("33333333-3333-4333-8333-333333333333"), W],
			ptyAt(second),
			(f) => {
				throw f;
			},
		);
		await nextMoment();
		expect(paneIdsByTab(layout()!)).toEqual([[first]]);
	});

	it("says a failed reading of an ended page, unless the Workspace was closed meanwhile", async () => {
		const { server, tree, close, ptyAt } = setup();
		const only = ptyAt(await started(tree));
		server.list = () => Promise.reject(new Error("not open any more"));
		const said: unknown[] = [];
		const ended = async (meanwhile: () => void) => {
			tree.exited([W], only, (f) => said.push(f));
			meanwhile();
			await nextMoment();
		};
		await ended(() => undefined);
		expect(said).toHaveLength(1);
		await ended(close);
		expect(said).toHaveLength(1);
	});

	it("keeps a pane kept after its program when its program ends", async () => {
		const { server, tree, layout, ptyAt } = setup();
		const first = await started(tree);
		const kept = await tree.newTab(W, {
			focus: false,
			what: newTerminal({ command: ["true"], keep: true }),
		});
		tree.exited([W], ptyAt(kept), (f) => {
			throw f;
		});
		await nextMoment();
		expect(paneIds(layout())).toEqual([first, kept]);
		expect(server.ptys.has(ptyAt(kept))).toBe(true);
	});

	it("refuses a layout call with no terminal, saying how to start one", async () => {
		const { tree } = setup();
		await expect(tree.zoom(W, aPaneId("rnone0001"))).rejects.toThrow(
			/'pane tab new' でターミナルを始めてください/u,
		);
	});

	it("ends a closed Workspace's terminal PTYs, and nothing else of the machine's", async () => {
		const { server, tree, ptyAt } = setup();
		const first = ptyAt(await started(tree));
		const other = "22222222-2222-4222-8222-222222222222";
		for (const [id, owner, workspaceId] of [
			["rother001", { kind: "terminal" }, other],
			["e1", { kind: "agent", agentId: anAgentId("a1") }, W],
		] as const)
			await server.spawn(
				aPtySpec({
					id: aPtyId(id),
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
		const terminal = (pane: string): PageOf<"terminal"> => ({
			id: pageOfPane(pane),
			content: { kind: "terminal", ptyId: ptyOfPane(pane) },
		});
		const adopted = (
			{ tabs: [tab] }: WorkspaceLayout,
			more: Pick<AdoptedTab, "order" | "active">,
		): AdoptedTab => ({
			tab: tab!,
			pages: held({ tabs: [tab!], activeId: tab!.id }).map((id) =>
				terminal(id.replace(/^page-/u, "")),
			),
			group: "ws-a",
			...more,
		});
		const quiet = { focus: false };
		const row = split(
			split(single(aNewPane("a1")), aPaneId("a1"), "right", aNewPane("a2"), {
				focus: true,
			}),
			aPaneId("a2"),
			"right",
			aNewPane("a3"),
			quiet,
		);
		const first = adopted(row, { order: 0, active: false });
		const pair = split(
			single(aNewPane("a4")),
			aPaneId("a4"),
			"down",
			aNewPane("a5"),
			quiet,
		);
		const second = adopted(zoom(pair, aPaneId("a4")), {
			order: 1,
			active: true,
		});
		// One pane of the first tab is gone (its program ended meanwhile).
		const { layout, pages } = takeIn(NO_PAGES, [
			{ page: terminal("a4"), adopted: second },
			{ page: terminal("a5"), adopted: second },
			{ page: terminal("a2"), adopted: first },
			{ page: terminal("a1"), adopted: first },
			{ page: terminal("plain1") },
		]);
		expect(placeOnScreen(layout!)).toBe(1);
		const [, , plain] = paneIdsByTab(layout!);
		expect(paneIdsByTab(layout!)).toEqual([["a1", "a2"], ["a4", "a5"], plain]);
		expect(held(layout)).toEqual(
			["a1", "a2", "a4", "a5", "plain1"].map(pageOfPane),
		);
		expect(layout!.tabs[0]!.focusedId).toBe("a2");
		expect(layout!.tabs[1]!.zoomedId).toBe("a4");
		// Into a layout there already: after its tabs, the one on screen kept.
		const more = takeIn({ layout, pages }, [{ page: terminal("plain2") }]);
		expect(placeOnScreen(more.layout!)).toBe(1);
		expect(more.layout!.tabs).toHaveLength(4);
		expect(held(more.layout).at(-1)).toBe(pageOfPane("plain2"));
	});
});

describe("a locked tab, through the tree", () => {
	const board = newPage({ kind: "board" });
	const leader = newPage({ kind: "leader" });
	const BOARD = aPaneId("rboard001");
	const LEAD = aPaneId("rlead0001");
	const LOCKED: WorkspaceLayout = withLockedTab(
		undefined,
		[
			{ id: BOARD, pageId: board.id },
			{ id: LEAD, pageId: leader.id },
		],
		"Orchestrator",
	);
	// No port reads the board or the leader: the app has none.
	const locked = () => {
		const agent = kind("agent");
		const editor = editorKind();
		return {
			...setup(
				new FakePtyServer(),
				{ pages: pagesById([board, leader]), layout: LOCKED },
				[agent.port, editor.port],
			),
			editor,
		};
	};

	it("keeps its panes whatever the kinds have; what runs beside it is taken in as an ordinary tab", async () => {
		const { tree, layout, server, ptyAt } = locked();
		await server.spawn(
			aPtySpec({
				id: aPtyId("rstray001"),
				owner: { kind: "terminal" },
				workspaceId: W,
				root: "/",
			}),
		);
		await tree.list(W);
		expect(layout()!.tabs[0]).toEqual(LOCKED.tabs[0]);
		expect(layout()!.tabs).toHaveLength(2);
		const [, , stray] = paneIds(layout());
		expect(paneIds(layout())).toEqual([BOARD, LEAD, stray]);
		expect(ptyAt(stray!)).toBe("rstray001");
	});

	it("lists its panes, the one with the keyboard among them, with no page of theirs read", async () => {
		const { tree } = locked();
		const listed = await tree.list(W);
		expect(
			listed?.map((one) => [
				one.id,
				one.page.content.kind,
				one.active,
				one.locked,
			]),
		).toEqual([
			[BOARD, "board", false, true],
			[LEAD, "leader", true, true],
		]);
	});

	it("refuses a close in a sentence, ending nothing", async () => {
		const { tree, layout, editor } = locked();
		await tree.push(W, LEAD, NEW_EDITOR);
		const before = layout();
		await expect(tree.close(W, [LEAD], true)).rejects.toThrow(/固定され/u);
		expect(editor.ended).toEqual([]);
		expect(layout()).toEqual(before);
	});

	it("a pane asked for in it is made in a tab of its own, then beside that tab's pane: the locked tab is as it was", async () => {
		const { tree, layout } = locked();
		const what = NEW_EDITOR;
		const first = await tree.split(W, LEAD, "right", { focus: true, what });
		expect(layout()!.tabs[0]).toEqual(LOCKED.tabs[0]);
		expect(layout()!.tabs).toHaveLength(2);
		expect(placeOnScreen(layout()!)).toBe(1);
		// The next one, asked for without the keys: the same ordinary tab,
		// and the screen stays where it is.
		await tree.selectTab(W, tabIn(layout()!, 0));
		const second = await tree.split(W, BOARD, "down", { focus: false, what });
		expect(layout()!.tabs).toHaveLength(2);
		expect(placeOnScreen(layout()!)).toBe(0);
		expect(paneIdsByTab(layout()!)[1]).toEqual([first, second]);
		// A tab made beside it, and closed again.
		const third = await tree.newTab(W, { focus: true, what });
		expect(layout()!.tabs).toHaveLength(3);
		await tree.close(W, [third], true);
		expect(layout()!.tabs).toHaveLength(2);
		expect(layout()!.tabs[0]).toEqual(LOCKED.tabs[0]);
	});

	it("an open goes over the pane, and closing it shows what was there", async () => {
		const { tree, layout, pageAt } = locked();
		const over = await tree.split(W, LEAD, "right", {
			focus: true,
			what: NEW_EDITOR,
			orOver: true,
		});
		expect(over).toBe(LEAD);
		expect(paneIds(layout())).toEqual([BOARD, LEAD]);
		expect(pageAt(LEAD).content.kind).toBe("editor");
		await expect(tree.detach(W, LEAD)).rejects.toThrow(/固定され/u);
		await tree.close(W, [LEAD], false, true);
		expect(layout()).toEqual(LOCKED);
	});
});

/** A terminal, an Editor window right of it, and a preview bound to that window. */
async function boundPair(options: { readonly refuse?: string } = {}) {
	const editor = editorKind(options.refuse);
	const made = setup(undefined, undefined, [editor.port]);
	const first = await started(made.tree);
	const windowId = await made.tree.split(W, first, "right", {
		focus: true,
		what: NEW_EDITOR,
	});
	const preview = await made.tree.split(W, windowId, "right", {
		focus: false,
		what: NEW_EDITOR,
		bound: true,
	});
	return { ...made, editor, first, window: windowId, preview };
}

describe("two bound panes, through the tree", () => {
	it("close together or not at all: a refusal of either keeps both", async () => {
		const {
			tree,
			layout,
			editor,
			first,
			window: windowId,
			preview,
		} = await boundPair();
		const panes = (await tree.list(W))!;
		expect(panes.find((one) => one.id === windowId)!.boundTo).toBe(preview);
		expect(panes.find((one) => one.id === preview)!.boundTo).toBe(windowId);
		await tree.close(W, [preview], false);
		expect(paneIds(layout())).toEqual([first]);
		expect(editor.ended).toHaveLength(2);
	});

	it("a refusal of one keeps both", async () => {
		const {
			tree,
			layout,
			editor,
			first,
			window: windowId,
			preview,
		} = await boundPair({
			refuse: "unsaved",
		});
		await expect(tree.close(W, [windowId], false)).rejects.toThrow();
		expect(paneIds(layout())).toEqual([first, windowId, preview]);
		expect(editor.ended).toEqual([]);
	});
});

describe("a bound pane whose partner's page ended by itself", () => {
	it("is closed too, what it owns ended", async () => {
		const { tree, layout, pageAt, editor, first, preview, told } =
			await boundPair();
		// The preview's window closed in the Editor, not by its pane.
		editor.pages.delete(pageAt(preview).id);
		await tree.list(W);
		expect(paneIds(layout())).toEqual([first]);
		expect(editor.ended).toHaveLength(1);
		expect(told).toEqual([]);
	});

	it("stays, an ordinary pane, and says why, when its kind refuses", async () => {
		const {
			tree,
			pageAt,
			told,
			editor,
			first,
			window: windowId,
			preview,
		} = await boundPair({ refuse: "unsaved" });
		editor.pages.delete(pageAt(preview).id);
		const panes = (await tree.list(W))!;
		expect(panes.map((one) => one.id)).toEqual([first, windowId]);
		expect(panes.find((one) => one.id === windowId)!.boundTo).toBeUndefined();
		expect(editor.ended).toEqual([]);
		expect(told).toHaveLength(1);
		expect(told[0]).toMatch(/残しました。$/u);
	});

	it("closed alone (`--alone`), the partner stays and nothing is said", async () => {
		const {
			tree,
			layout,
			editor,
			first,
			window: windowId,
			preview,
			told,
		} = await boundPair();
		await tree.close(W, [preview], false, false, true);
		expect(paneIds(layout())).toEqual([first, windowId]);
		expect(editor.ended).toHaveLength(1);
		expect(told).toEqual([]);
	});
});

describe("an arrangement that did not read", () => {
	it("takes back in everything still running, each in a tab of its own: terminals, Agents and Editor windows", async () => {
		const server = new FakePtyServer();
		await server.spawn(
			aPtySpec({
				id: aPtyId("rterm0001"),
				owner: { kind: "terminal" },
				workspaceId: W,
				root: "/",
			}),
		);
		const agent = kind("agent");
		const one = agent.add(newAgent(), "Agent");
		const editor = kind("editor");
		const files = ["a.ts", "b.ts"].map((name) => editor.add(newEditor(), name));
		// Nothing laid out: what was saved did not read.
		const { tree, layout } = setup(server, NO_PAGES, [agent.port, editor.port]);
		const panes = (await tree.list(W))!;
		const terminals = panes.flatMap(({ page }) =>
			isPageOf(page, "terminal") ? [page] : [],
		);
		expect(terminals.map((page) => page.content.ptyId)).toEqual(["rterm0001"]);
		expect(panes.map((pane) => pane.page.id).sort()).toEqual(
			[one, ...files, ...terminals].map((page) => page.id).sort(),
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
			what: NEW_SHELL,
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
			what: NEW_SHELL,
		});
		expect(server.ptys.size).toBe(1);
		expect(ended()).toBeUndefined();
	});

	it("terminals gone at the first reading of a run: a new shell where each was, in its own pane, said once and as no failure", async () => {
		const before = setup();
		const kept = await started(before.tree);
		const moved = await before.tree.newTab(W, {
			focus: true,
			what: NEW_SHELL,
		});
		const inside = await before.tree.newTab(W, {
			focus: true,
			what: newTerminal({ ...SHELL, container: true }),
		});
		const { ptyAt } = before;
		before.places.moved(ptyAt(moved), "/work/alpha/src");
		before.places.moved(ptyAt(inside), "/home/user");
		const layout = before.layout();
		// The machine restarted: no PTY is left. A page draws its pane at once.
		const after = setup(undefined, before.pages(), [], true, before.places);
		await after.tree.made(W, before.pageAt(moved));
		expect([...after.server.ptys.keys()].sort()).toEqual(
			[kept, moved, inside].map(ptyAt).sort(),
		);
		expect(after.layout()).toEqual(layout);
		const spec = (id: PaneId) => after.server.ptys.get(ptyAt(id))!.spec;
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
		after.server.end(ptyAt(moved));
		expect((await after.tree.list(W))!.map((pane) => pane.id)).toEqual([
			kept,
			inside,
		]);
		expect(after.told).toHaveLength(1);
	});

	it("a terminal whose folder is gone opens in the Workspace's; one that cannot be opened says why and leaves", async () => {
		const before = setup();
		const paneId = await started(before.tree);
		before.places.moved(before.ptyAt(paneId), "/work/gone");
		const server = new FakePtyServer();
		const spawn = server.spawn.bind(server);
		server.spawn = (spec) =>
			spec.root === "/work/gone"
				? Promise.reject(new Error("no such folder"))
				: spawn(spec);
		const after = setup(server, before.pages(), [], true, before.places);
		await after.tree.list(W);
		expect(server.ptys.get(before.ptyAt(paneId))!.spec.root).toBe(
			"/work/alpha",
		);
		expect(after.notAnew).toEqual([]);

		const none = new FakePtyServer();
		none.spawn = () => Promise.reject(new Error("no tmux"));
		const failed = setup(none, before.pages(), [], true, before.places);
		await failed.tree.list(W);
		expect(failed.notAnew).toEqual([new Error("no tmux")]);
		expect(failed.layout()).toBeUndefined();
		expect(failed.told).toEqual([]);
	});

	it("a machine that does not answer yet: its terminals stay as they are, and are read once it does", async () => {
		const before = setup();
		const paneId = await started(before.tree);
		const server = new FakePtyServer();
		const list = server.list.bind(server);
		server.list = () => Promise.reject(new Error("no route to host"));
		const after = setup(server, before.pages(), [], true, before.places);
		await expect(after.tree.list(W)).rejects.toThrow("no route to host");
		expect(after.layout()).toEqual(before.layout());
		expect(server.ptys.size).toBe(0);
		server.list = list;
		await after.tree.list(W);
		expect([...server.ptys.keys()]).toEqual([before.ptyAt(paneId)]);
	});

	it("a pane that ends after the first reading only leaves", async () => {
		const { server, tree, layout, ended, ptyAt } = setup();
		const first = await started(tree);
		server.end(ptyAt(first));
		await tree.list(W);
		expect(layout()).toBeUndefined();
		expect(ended()).toBeUndefined();
	});
});

describe("every kind of page, through its port", () => {
	it("a page not owned by its pane: shown again where asked, live there, the old pane dimmed; closing a pane leaves it alive and listed", async () => {
		const browser = kind("browser");
		const docs = browser.add(newBrowser(), "docs");
		const { tree, labels, pageAt } = setup(undefined, undefined, [
			browser.port,
		]);
		const first = await started(tree);
		const what = { kind: "existing", page: docs } as const;
		const a = await tree.split(W, first, "right", { focus: true, what });
		const b = await tree.newTab(W, { focus: true, what });
		const panes = (await tree.list(W))!;
		expect(panes.map((pane) => [pane.id, pane.page, pane.drawnAt])).toEqual([
			[first, pageAt(first), undefined],
			[a, docs, b],
			[b, docs, undefined],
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
			{ page: docs, label: "docs" },
		]);
		// The thing closed: its panes go at the next reading.
		const c = await tree.newTab(W, { focus: true, what });
		browser.pages.delete(docs.id);
		expect((await tree.list(W))!.map((pane) => pane.id)).not.toContain(c);
	});

	it("a page owned by its pane: made for it, never shown twice, taken in as a tab when the tree does not hold it, ended when its pane closes", async () => {
		const agents = agentKind();
		const cli = agents.add(newAgent(), "started from the CLI");
		const { server, tree, layout, pageAt } = setup(undefined, undefined, [
			agents.port,
		]);
		// Nothing laid out yet: the Agent is taken in as the first tab, and
		// no shell is started beside it.
		const first = (await tree.ensure(W))!;
		expect((await tree.list(W))!).toMatchObject([
			{ id: first, page: cli, tabPlace: 0 },
		]);
		expect(server.ptys.size).toBe(0);
		const made = await tree.split(W, first, "down", {
			focus: true,
			what: NEW_AGENT,
		});
		const its = pageAt(made);
		expect(its.id).not.toBe(cli.id);
		expect(
			(await tree.list(W))!.find((pane) => pane.id === made)!.page,
		).toEqual(its);
		await expect(
			tree.newTab(W, { focus: true, what: { kind: "existing", page: cli } }),
		).rejects.toThrow(/2 か所には表示しません/u);
		await tree.close(W, [made], false);
		expect(agents.ended).toEqual([its.id]);
		expect(paneIds(layout())).not.toContain(made);
	});
});

describe("a page whose name the app model holds", () => {
	it("is listed by the name it has now, and is not named again in the labels", async () => {
		let name = "Codex";
		const agents = kind("agent");
		const agent = agents.add(newAgent(), name);
		const { tree, labels } = setup(undefined, undefined, [
			{ ...agents.port, nameOf: () => name },
		]);
		const first = await started(tree);
		const placed = await tree.show(W, agent);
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
	it("is said with its name, and no more once it is drawn as its kind", async () => {
		const editor = kind("editor");
		const page = newEditor();
		editor.pages.set(page.id, {
			page,
			label: "ファイルツリー",
			glyph: "fileTree",
		});
		const { tree, faces } = setup(undefined, undefined, [editor.port]);
		await started(tree);
		await tree.show(W, page);
		await tree.list(W);
		expect(faces()[page.id]).toEqual({
			label: "ファイルツリー",
			glyph: "fileTree",
		});
		// A file opened in the same window.
		editor.add(page, "a.ts");
		await tree.list(W);
		expect(faces()[page.id]).toEqual({ label: "a.ts", glyph: "editor" });
	});
});

describe("show: a page opened where the person is", () => {
	it("panes it right of the focused pane, focuses the pane it has, takes a dimmed one live, and refuses one there is none of", async () => {
		const pages = kind("extension");
		const pager = pages.add(pagerPage(), "Pager");
		const { tree, labels, pageAt } = setup(undefined, undefined, [pages.port]);
		const first = await started(tree);
		const placed = await tree.show(W, pager);
		const panes = (await tree.list(W))!;
		expect(panes.map((pane) => [pane.id, pane.page])).toEqual([
			[first, pageAt(first)],
			[placed, pager],
		]);
		expect(panes.find((pane) => pane.id === placed)!.active).toBe(true);
		expect(labels()[placed]).toBe("Pager");
		// Shown again from elsewhere: the pane it has, focused; nothing new.
		await tree.focus(W, first);
		expect(await tree.show(W, pager)).toBe(placed);
		expect((await tree.list(W))!).toHaveLength(2);
		// Its live rendering elsewhere: the pane it had takes it back.
		const other = await tree.newTab(W, {
			focus: true,
			what: { kind: "existing", page: pager },
		});
		expect(
			(await tree.list(W))!.find((pane) => pane.id === placed)!.drawnAt,
		).toBe(other);
		expect(await tree.show(W, pager)).toBe(other);
		await expect(
			tree.show(
				W,
				newPage({ kind: "extension", extension: anExtension("me/gone") }),
			),
		).rejects.toThrow("そのページはこのワークスペースにもうありません。");
	});

	it("a kind with a strip (the browser): a page no pane shows goes into the tab's strip, a second one is only made by a split, and a pane whose page ended shows another", async () => {
		const browser = kind("browser");
		const [one, two, three, gone] = [1, 2, 3, 4].map((n) =>
			browser.add(newBrowser(), `web ${String(n)}`),
		);
		const { labels, tree } = setup(undefined, undefined, [browser.port]);
		const first = await started(tree);
		// No strip in the tab: one is made, right of the focused pane.
		const view = await tree.show(W, one!);
		expect(view).not.toBe(first);
		// Another web tab: into the same pane, not a new one.
		expect(await tree.show(W, two!, { focus: false })).toBe(view);
		const browsers = async () =>
			(await tree.list(W))!
				.filter((pane) => pane.page.content.kind === "browser")
				.map((pane) => [pane.id, pane.page.id] as const);
		expect(await browsers()).toEqual([[view, two!.id]]);
		// The strip's press: the pane shows the one named.
		await tree.turnTo(W, view, one!.id);
		// Its tab is called what it shows now, before the next reading.
		expect(labels()[view]).toBe("web 1");
		expect(await browsers()).toEqual([[view, one!.id]]);
		browser.pages.delete(gone!.id);
		await expect(tree.turnTo(W, view, gone!.id)).rejects.toThrow(
			/もうありません/u,
		);
		// Its web tab closed: the pane stays and shows another.
		browser.pages.delete(one!.id);
		const [[still, now]] = (await browsers()) as [readonly [PaneId, PageId]];
		expect(still).toBe(view);
		expect([two!.id, three!.id]).toContain(now);
		// The last web tab closed: the pane goes.
		browser.pages.clear();
		expect(await browsers()).toEqual([]);
	});

	it("a web tab not drawn yet (kept from the last run, or behind the strip's) goes to the pane that shows it or the strip on screen, never a second one", async () => {
		const browser = kind("browser");
		const [one, two, three] = [1, 2, 3].map((n) =>
			browser.add(newBrowser(), `web ${String(n)}`),
		);
		const { tree, layout, pageAt } = setup(undefined, undefined, [
			browser.port,
		]);
		await started(tree);
		const view = await tree.show(W, one!);
		const views = () =>
			paneIds(layout())
				.filter((id) => pageAt(id).content.kind === "browser")
				.map((id) => [id, pageAt(id).id]);
		// The pane shows "1"; "2" is a tab of the strip no pane shows.
		expect(await tree.show(W, two!)).toBe(view);
		expect(views()).toEqual([[view, two!.id]]);
		// The person is on another layout tab, with no strip in it.
		await tree.newTab(W, { focus: true, what: NEW_SHELL });
		expect(placeOnScreen(layout()!)).toBe(1);
		// The web tab the pane in the other layout tab shows: that pane, its
		// tab brought on screen; nothing new.
		expect(await tree.show(W, two!)).toBe(view);
		expect(placeOnScreen(layout()!)).toBe(0);
		expect(views()).toEqual([[view, two!.id]]);
		// Back on the tab with no strip: a web tab no pane shows is split in.
		await tree.selectTab(W, tabIn(layout()!, 1));
		const second = await tree.show(W, three!);
		expect(second).not.toBe(view);
		expect(placeOnScreen(layout()!)).toBe(1);
		expect(views()).toEqual([
			[view, two!.id],
			[second, three!.id],
		]);
		// A web tab the browser does not list is refused, never split in.
		await expect(tree.show(W, newBrowser())).rejects.toThrow();
		expect(views()).toHaveLength(2);
	});

	it("shown beside a pane: right of it, in its tab, without the keyboard", async () => {
		const pages = kind("extension");
		const pager = pages.add(pagerPage(), "Pager");
		const { tree } = setup(undefined, undefined, [pages.port]);
		const first = await started(tree);
		const other = await tree.newTab(W, {
			focus: true,
			what: NEW_SHELL,
		});
		const placed = await tree.show(W, pager, {
			focus: false,
			besideId: first,
		});
		const panes = (await tree.list(W))!;
		expect(panes.find((pane) => pane.id === placed)!.tabId).toBe(
			panes.find((pane) => pane.id === first)!.tabId,
		);
		expect(panes.find((pane) => pane.id === other)!.active).toBe(true);
	});

	it("in a tab of its own when asked so and no pane shows it, else at the pane that does, whichever tab it is in", async () => {
		const groups = kind("group");
		const group = groups.add(newPage({ kind: "group" }), "グループ");
		const { tree, layout } = setup(undefined, undefined, [groups.port]);
		const first = await started(tree);
		const open = () => tree.show(W, group, { focus: true, ownTab: true });
		// Asked twice at once: one tab, not two.
		const [placed, again] = await Promise.all([open(), open()]);
		expect(again).toBe(placed);
		expect(
			(await tree.list(W))!.map((pane) => [
				pane.id,
				pane.page.content.kind,
				pane.tabPlace,
			]),
		).toEqual([
			[first, "terminal", 0],
			[placed, "group", 1],
		]);
		expect(placeOnScreen(layout()!)).toBe(1);
		// From another tab: its pane's tab comes on screen, nothing is made.
		await tree.selectTab(W, tabIn(layout()!, 0));
		expect(await open()).toBe(placed);
		expect(placeOnScreen(layout()!)).toBe(1);
		expect((await tree.list(W))!).toHaveLength(2);
	});

	it("starts the tree with it when nothing is laid out", async () => {
		const pages = kind("extension");
		const pager = pages.add(pagerPage(), "Pager");
		const { tree, server } = setup(undefined, undefined, [pages.port]);
		const placed = await tree.show(W, pager);
		expect((await tree.list(W))!).toMatchObject([
			{ id: placed, page: pager, tabPlace: 0 },
		]);
		expect(server.ptys.size).toBe(0);
	});
});

describe("a Workspace starts with nothing", () => {
	it("a page that comes first is alone in it, and its last pane closed leaves it empty when seen again", async () => {
		const agents = agentKind();
		const { tree, server, layout } = setup(undefined, undefined, [agents.port]);
		await tree.shown(W, { cols: 80, rows: 24 });
		const placed = await tree.show(W, agents.add(newAgent(), "Agent"));
		expect((await tree.list(W))!.map((one) => one.page.content.kind)).toEqual([
			"agent",
		]);
		expect(server.ptys.size).toBe(0);
		await tree.close(W, [placed], true);
		await tree.shown(W, { cols: 80, rows: 24 });
		expect(layout()).toBeUndefined();
		expect(server.ptys.size).toBe(0);
	});
});

describe("a close, one rule for every kind", () => {
	it("a terminal with a program in front of its shell refuses, saying what runs; its idle shell and an ended program close at once", async () => {
		const { server, tree, ptyAt } = setup();
		const first = await started(tree);
		const busy = await tree.newTab(W, {
			focus: true,
			what: NEW_SHELL,
		});
		const pty = ptyAt(busy);
		server.front(pty, "vim");
		await expect(tree.close(W, [busy], false)).rejects.toThrow(
			/vim is running in it.*--force closes it anyway/u,
		);
		expect(server.ptys.has(pty)).toBe(true);
		server.front(pty, "bash", { argv: "/bin/bash ./deploy.sh" });
		await expect(tree.close(W, [busy], false)).rejects.toThrow(
			/deploy\.sh is running in it/u,
		);
		// A shell started inside its shell is at a prompt too.
		server.front(pty, "bash", { argv: "bash -i", stopped: "vim a.ts" });
		await expect(tree.close(W, [busy], false)).rejects.toThrow(
			/vim a\.ts is stopped in it/u,
		);
		server.front(pty, "bash", { argv: "bash -i" });
		await tree.close(W, [busy], false);
		expect(server.ptys.has(pty)).toBe(false);
		// A command's pane has no shell of its own: it refuses while it runs.
		const job = await tree.newTab(W, {
			focus: true,
			what: newTerminal({ command: ["make"], keep: true }),
		});
		await expect(tree.close(W, [job], false)).rejects.toThrow(
			/make is running/u,
		);
		expect(first).toBeDefined();
	});

	it("closes all or none: every refuser is named in one error, and --force closes them all", async () => {
		const agents = agentKind("a turn is in progress");
		const { server, tree, pageAt, ptyAt } = setup(undefined, undefined, [
			agents.port,
		]);
		const first = await started(tree);
		const agentId = await tree.split(W, first, "right", {
			focus: true,
			what: NEW_AGENT,
		});
		const busy = await tree.split(W, first, "down", {
			focus: true,
			what: NEW_SHELL,
		});
		const its = pageAt(agentId).id;
		server.front(ptyAt(busy), "cargo");
		const refused = await tree
			.close(W, [first, agentId, busy], false)
			.catch((failure: unknown) => failure);
		expect(refused).toBeInstanceOf(EndRefused);
		expect((refused as EndRefused).refusals.map((one) => one.paneId)).toEqual([
			agentId,
			busy,
		]);
		// None closed: not even the idle shell.
		expect(server.ptys.has(ptyAt(first))).toBe(true);
		expect(agents.ended).toEqual([]);
		await tree.close(W, [first, agentId, busy], true);
		expect(server.ptys.size).toBe(0);
		expect(agents.ended).toEqual([its]);
	});
});

describe("a page opened over what a pane shows", () => {
	/** A terminal, and an Editor window opened over it in its pane. */
	async function covered(editors = editorKind()) {
		const made = setup(undefined, undefined, [editors.port]);
		const paneId = await started(made.tree);
		const terminal = made.pageAt(paneId);
		const pty = made.ptyAt(paneId);
		expect(await made.tree.push(W, paneId, NEW_EDITOR)).toBe(paneId);
		const shown = async () =>
			(await made.tree.list(W))?.map((one) => [
				one.id,
				one.page.content.kind,
				one.active,
			]);
		return { ...made, editors, pane: paneId, terminal, pty, shown };
	}

	it("an Editor window over a terminal: the terminal keeps running under it, is not taken in as a stray, and comes back when the window ends", async () => {
		const {
			server,
			tree,
			layout,
			editors,
			pane: paneId,
			terminal,
			pty,
			pageAt,
			shown,
		} = await covered();
		expect(await shown()).toEqual([[paneId, "editor", true]]);
		expect(server.ptys.has(pty)).toBe(true);
		expect(layout()?.tabs).toHaveLength(1);
		expect(
			await tree.holder(W, "terminal", ({ page }) => page.id === terminal.id),
		).toBe(paneId);
		// Held, both: what a record kept by a page's id is kept for.
		expect([...tree.held(W)].sort()).toEqual(
			[terminal.id, pageAt(paneId).id].sort(),
		);
		// The window ended by itself (`:q` reaches the tree as a close of its
		// top; a window gone from the Editor's own list reads the same).
		editors.pages.clear();
		expect(await shown()).toEqual([[paneId, "terminal", true]]);
		expect(tree.held(W)).toEqual([terminal.id]);
		expect(tree.held(aWorkspaceId("no such workspace"))).toEqual([]);
	});

	it("whether the Workspace has a page is read while a request of its is under way", async () => {
		const editors = kind("editor");
		const made = Promise.withResolvers<PageOf<"editor">>();
		const { tree, pageAt } = setup(undefined, undefined, [
			{
				...editors.port,
				making: { kind: "made-first", make: () => made.promise },
			},
		]);
		const first = await started(tree);
		const terminal = pageAt(first).id;
		const window = tree.push(W, first, NEW_EDITOR);
		expect(tree.busy(W)).toBe(true);
		expect(
			await tree.has(W, "terminal", ({ page }) => page.id === terminal),
		).toBe(true);
		expect(await tree.has(W, "terminal", () => false)).toBe(false);
		expect(tree.busy(W)).toBe(true);
		made.resolve(editors.add(newEditor(), "editor 1"));
		await window;
	});

	it("close --top ends only what the pane shows; a close of the pane ends everything it holds, all or none", async () => {
		const {
			server,
			tree,
			editors,
			pane: paneId,
			pty,
			pageAt,
			shown,
		} = await covered();
		const windowId = pageAt(paneId).id;
		await tree.close(W, [paneId], false, true);
		expect(editors.ended).toEqual([windowId]);
		expect(server.ptys.has(pty)).toBe(true);
		expect(await shown()).toEqual([[paneId, "terminal", true]]);

		// Again, and now the terminal under it runs something: the whole
		// pane refuses, naming the pane the person sees, and nothing ends.
		await tree.push(W, paneId, NEW_EDITOR);
		const again = pageAt(paneId).id;
		server.front(pty, "git");
		const refused = await tree
			.close(W, [paneId], false)
			.catch((failure: unknown) => failure);
		expect(refused).toBeInstanceOf(EndRefused);
		expect((refused as EndRefused).refusals.map((one) => one.paneId)).toEqual([
			paneId,
		]);
		expect(editors.ended).toEqual([windowId]);
		await tree.close(W, [paneId], true);
		expect(editors.ended).toEqual([windowId, again]);
		expect(server.ptys.has(pty)).toBe(false);
		expect(await tree.list(W)).toBeUndefined();
	});

	it("a page that does not end is said, and keeps no other of the close from ending", async () => {
		const editors = editorKind();
		const {
			server,
			tree,
			pane: paneId,
			pty,
		} = await covered({
			...editors,
			port: {
				...editors.port,
				end: () => Promise.reject(new Error("the editor did not end")),
			},
		});
		await expect(tree.close(W, [paneId], true)).rejects.toThrow(
			"the editor did not end",
		);
		expect(server.ptys.has(pty)).toBe(false);
	});

	it("a terminal that ends under a window leaves the window in its pane", async () => {
		const { server, tree, pane: paneId, pty, shown } = await covered();
		await server.kill(pty);
		expect(await shown()).toEqual([[paneId, "editor", true]]);
		await tree.close(W, [paneId], false, true);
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
		const { tree, layout, pageAt, ptyAt } = setup(server);
		const first = await started(tree);
		server.holding = true;
		const what = NEW_SHELL;
		const splitting = tree.split(W, first, "right", {
			focus: true,
			what,
			fresh: () => what,
		});
		await nextMoment();
		// The pane is in the tree, with the keyboard; its PTY is not made yet,
		// and a reading meanwhile (`fresh`) did not take it for one that ended.
		const made = paneIds(layout()).find((id) => id !== first)!;
		expect(made).toBeDefined();
		expect(layout()!.tabs[0]!.focusedId).toBe(made);
		expect(server.ptys.has(ptyAt(made))).toBe(false);
		let here: boolean | undefined;
		void tree.made(W, pageAt(made)).then((answer) => {
			here = answer;
		});
		await nextMoment();
		expect(here).toBeUndefined();
		server.letGo();
		expect(await splitting).toBe(made);
		await nextMoment();
		// Made here and not drawn yet: said once, to its first view.
		expect(here).toBe(true);
		expect(await tree.made(W, pageAt(made))).toBe(false);
		expect(server.ptys.get(ptyAt(made))!.spec.size).toEqual({
			cols: 50,
			rows: 40,
		});
		// Nothing waits for a page that is not being made.
		await tree.made(W, pageAt(first));
	});

	it("takes the pane out again when its PTY could not be made, and says the failure", async () => {
		const server = new SlowPtyServer();
		const { tree, layout, pageAt } = setup(server);
		const first = await started(tree);
		server.holding = true;
		server.refuses = new Error("no more ptys");
		const tab = tree.newTab(W, {
			focus: true,
			what: NEW_SHELL,
		});
		await nextMoment();
		expect(layout()!.tabs).toHaveLength(2);
		const made = pageAt(layout()!.tabs[1]!.focusedId);
		server.letGo();
		await expect(tab).rejects.toThrow("no more ptys");
		expect(paneIdsByTab(layout()!)).toEqual([[first]]);
		// Never made: its view is told nothing, and asks the server.
		expect(await tree.made(W, made)).toBe(false);
	});

	it("takes closed panes out of the tree before their pages have ended", async () => {
		const server = new SlowPtyServer();
		const { tree, layout, ptyAt } = setup(server);
		const first = await started(tree);
		const other = await tree.split(W, first, "right", {
			focus: true,
			what: NEW_SHELL,
		});
		const pty = ptyAt(other);
		server.holding = true;
		const closing = tree.close(W, [other], false);
		await nextMoment();
		expect(paneIdsByTab(layout()!)).toEqual([[first]]);
		expect(server.ptys.has(pty)).toBe(true);
		server.letGo();
		await closing;
		expect(server.ptys.has(pty)).toBe(false);
	});

	it("reads only the kinds whose pages a close ends: none of the terminals for an editor's pane", async () => {
		const server = new SlowPtyServer();
		const editor = editorKind();
		const { tree, layout, pageAt } = setup(server, undefined, [editor.port]);
		const first = await started(tree);
		const files = await tree.split(W, first, "left", {
			focus: true,
			what: NEW_EDITOR,
		});
		const file = pageAt(files).id;
		const before = server.listings;
		await tree.close(W, [files], false);
		expect(server.listings).toBe(before);
		expect(editor.ended).toEqual([file]);
		expect(paneIdsByTab(layout()!)).toEqual([[first]]);
	});

	it("reads only its pane of origin's kind before a new page is made: no listing of the terminals for a split of an editor's pane", async () => {
		const server = new SlowPtyServer();
		const editor = editorKind();
		const { tree } = setup(server, undefined, [editor.port]);
		const first = await started(tree);
		const files = await tree.split(W, first, "left", {
			focus: true,
			what: NEW_EDITOR,
		});
		const what = NEW_SHELL;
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
			what: NEW_SHELL,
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
	const agentIn = (pane: string) =>
		[pageOfPane(pane), { kind: "agent", agentId: anAgentId(pane) }] as const;
	const contents = {
		...Object.fromEntries([agentIn("a"), agentIn("b")]),
		[pageOfPane("g")]: { kind: "group" } as const,
	};
	const was = laidWith(
		newTab(single(aNewPane("b")), aNewPane("a"), true),
		contents,
	);
	const shown = laidWith(newTab(was.layout!, aNewPane("g"), true), contents);
	const [b, a, g] = shown.layout!.tabs;

	it("leaves the tree exactly as it was before", async () => {
		const { tree, layout } = setup(undefined, shown);
		await tree.putBack(W, shown, was);
		expect(layout()).toBe(was.layout);
	});

	it("takes only its pane once the tree has moved, and the keys go back where they were", async () => {
		const moved = laidWith({ ...shown.layout!, tabs: [a!, b!, g!] }, contents);
		const { tree, layout } = setup(undefined, moved);
		await tree.putBack(W, shown, was);
		expect(paneIdsByTab(layout()!)).toEqual([["a"], ["b"]]);
		expect(placeOnScreen(layout()!)).toBe(0);
	});

	it("leaves the keys where the person has put them since", async () => {
		const { tree, layout } = setup(
			undefined,
			laidWith({ ...shown.layout!, activeId: b!.id }, contents),
		);
		await tree.putBack(W, shown, was);
		expect(layout()).toEqual({ ...was.layout, activeId: b!.id });
	});
});
