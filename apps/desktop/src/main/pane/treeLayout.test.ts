import { describe, expect, it } from "vitest";
import { residents, type WorkspaceLayout } from "../../model/layoutTree.js";
import { FakePtyServer } from "../pty/fakePtyServer.js";
import { endWorkspaceTerminals, TreeLayout } from "./treeLayout.js";

const W = "11111111-1111-4111-8111-111111111111";
const SHELL = { command: [], keep: false };

function setup() {
	const server = new FakePtyServer();
	let layout: WorkspaceLayout | undefined;
	const writes: (WorkspaceLayout | undefined)[] = [];
	const tree = new TreeLayout({
		layout: () => layout,
		setLayout: (_w, next) => {
			layout = next;
			writes.push(next);
		},
		ptys: () => Promise.resolve(server),
		root: () => "/work/alpha",
		watch: () => undefined,
	});
	tree.setArea(W, { cols: 100, rows: 40 });
	return { server, tree, layout: () => layout, writes };
}

describe("a Workspace's terminal laid out by DevHub", () => {
	it("starts one shell pane at the whole area, and only once", async () => {
		const { server, tree, layout } = setup();
		const first = await tree.ensure(W);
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
		expect(residents(layout()!)).toEqual([{ id: first, tab: 0 }]);
	});

	it("spawns a split's PTY at the size of its place", async () => {
		const { server, tree } = setup();
		const first = await tree.ensure(W);
		const id = await tree.split(W, first, "right", {
			size: { cells: 30 },
			focus: true,
			terminal: { command: ["htop", "-d", "5"], cwd: "/tmp", keep: true },
		});
		expect(server.ptys.get(id)!.spec).toMatchObject({
			root: "/tmp",
			command: { file: "htop", args: ["-d", "5"] },
			size: { cols: 30, rows: 40 },
			keepAfterExit: true,
		});
		const panes = (await tree.list(W))!;
		expect(panes.map((pane) => [pane.id, pane.width, pane.active])).toEqual([
			[first, 70, false],
			[id, 30, true],
		]);
	});

	it("drops a pane whose PTY is gone and takes in a PTY it did not hold", async () => {
		const { server, tree, layout } = setup();
		const first = await tree.ensure(W);
		const second = await tree.split(W, first, "down", {
			focus: false,
			terminal: SHELL,
		});
		server.end(second);
		await server.spawn({
			id: "rstray001",
			owner: { kind: "terminal" },
			workspaceId: W,
			root: "/",
			keepAfterExit: false,
		});
		// Another Workspace's PTY, and an Agent's: neither is this tree's.
		await server.spawn({
			id: "rother001",
			owner: { kind: "terminal" },
			workspaceId: "22222222-2222-4222-8222-222222222222",
			root: "/",
			keepAfterExit: false,
		});
		const panes = (await tree.list(W))!;
		expect(panes.map((pane) => pane.id)).toEqual([first, "rstray001"]);
		expect(residents(layout()!)).toEqual([
			{ id: first, tab: 0 },
			{ id: "rstray001", tab: 1 },
		]);
	});

	it("has no terminal once its last pane ends, and none is made by reading", async () => {
		const { server, tree, layout } = setup();
		const first = await tree.ensure(W);
		server.end(first);
		expect(await tree.list(W)).toBeUndefined();
		expect(layout()).toBeUndefined();
		expect(server.ptys.size).toBe(0);
	});

	it("takes out a pane the stream says ended, in whichever Workspace holds it", async () => {
		const setupServer = setup();
		const { tree, layout } = setupServer;
		const first = await tree.ensure(W);
		const second = await tree.newTab(W, { focus: true, terminal: SHELL });
		const { server } = setupServer;
		server.end(second);
		tree.exited(["33333333-3333-4333-8333-333333333333", W], second, (f) => {
			throw f;
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(residents(layout()!)).toEqual([{ id: first, tab: 0 }]);
	});

	it("keeps a pane kept after its program when its program ends", async () => {
		const { server, tree, layout } = setup();
		const first = await tree.ensure(W);
		const kept = await tree.newTab(W, {
			focus: false,
			terminal: { command: ["true"], keep: true },
		});
		tree.exited([W], kept, (f) => {
			throw f;
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(residents(layout()!).map((one) => one.id)).toEqual([first, kept]);
		expect(server.ptys.has(kept)).toBe(true);
	});

	it("refuses a layout call with no terminal, saying how to start one", async () => {
		const { tree } = setup();
		await expect(tree.zoom(W, "rnone0001")).rejects.toThrow(
			/'pane show terminal' starts it/u,
		);
	});

	it("ends a closed Workspace's terminal PTYs, and nothing else of the machine's", async () => {
		const { server, tree } = setup();
		const first = await tree.ensure(W);
		const other = "22222222-2222-4222-8222-222222222222";
		for (const [id, owner, workspaceId] of [
			["rother001", { kind: "terminal" }, other],
			["e1", { kind: "agent", agentId: "a1" }, W],
		] as const)
			await server.spawn({
				id,
				owner,
				workspaceId,
				root: "/",
				keepAfterExit: false,
			});
		await endWorkspaceTerminals(server, W);
		const left = (await server.list()).ptys.map((pty) => pty.id).sort();
		expect(left).not.toContain(first);
		expect(left).toEqual(["e1", "rother001"]);
	});
});
