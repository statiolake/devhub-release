import { describe, expect, it } from "vitest";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { sidebarWorkspaces } from "../../model/sidebarOrder.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId, workspaceId } from "../../model/ids.js";
import { aWorkspaceId } from "../../model/ids.testKit.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import {
	type HeldWorkspace,
	UnheldCloser,
	unheldWorkspaces,
} from "./unheldWorkspaces.js";
import { bothRead, type Reason } from "../../model/refusal.js";

const fake = AgentProfile.create(
	agentProfileId("codex"),
	"Codex",
	"codex",
	"codex",
);
const SCRATCH = workspaceId("0f6b1c52-7a3d-4e18-9c40-5d2e8f7a6b31");
const ORCHESTRATOR = workspaceId("6e2d9a04-1b5c-4f73-8a26-c3f0e4d7b985");
const TREE = workspaceId("550e8400-e29b-41d4-a716-4466554400b2");
const MEMBER = agentId("550e8400-e29b-41d4-a716-4466554400c1");
const MINE = agentId("550e8400-e29b-41d4-a716-4466554400c2");

/**
 * The orchestrator's worktree (opened from its side: managed, not the
 * person's), with its member and an agent the person started there.
 */
function orchestratorsWorktree() {
	const model = scratchModel();
	const tree = localWorkspace("/src/app_12", TREE);
	tree.setPinned(false);
	tree.setManaged(true);
	model.addWorkspace(tree);
	addRunningAgent(model, TREE, MEMBER, fake);
	model.setAgentManaged(MEMBER, true);
	addRunningAgent(model, TREE, MINE, fake);
	return model;
}

const unheldIds = (model: ReturnType<typeof scratchModel>) =>
	unheldWorkspaces(model.snapshot()).map((one) => one.id);

describe("what holds a Workspace open", () => {
	const ws = (overrides: Partial<HeldWorkspace>): HeldWorkspace => ({
		id: aWorkspaceId("w"),
		label: "w",
		agents: [],
		...overrides,
	});

	it("is Scratch, the Orchestrator's, the person's rows or an agent; nothing else", () => {
		const snapshot = {
			scratchWorkspaceId: SCRATCH,
			orchestratorWorkspaceId: ORCHESTRATOR,
			workspaces: [
				ws({ id: SCRATCH }),
				ws({ id: ORCHESTRATOR }),
				ws({ id: aWorkspaceId("pinned"), pinned: true }),
				ws({ id: aWorkspaceId("managed"), managed: true }),
				ws({ id: aWorkspaceId("agent"), agents: [{}] }),
				ws({ id: aWorkspaceId("nobody") }),
			],
		};
		expect(unheldWorkspaces(snapshot).map((one) => one.id)).toEqual([
			"managed",
			"nobody",
		]);
	});

	it("a Workspace the done sweep let go of with the person's agent in it is theirs while it is there, and held by nothing once it has gone", () => {
		const model = orchestratorsWorktree();
		// The member closes: only the person's agent is left, and the done
		// sweep takes it off the orchestrator's side (`release`).
		model.agentExited(MEMBER);
		model.setWorkspaceManaged(TREE, false);
		const rows = () =>
			sidebarWorkspaces(model.snapshot()).rows.map((one) => one.id);
		// Drawn among the person's rows with their agent, not nowhere.
		expect(rows()).toContain(TREE);
		expect(unheldIds(model)).toEqual([]);
		// The person closes their agent: nothing holds it any more.
		model.agentExited(MINE);
		expect(rows()).not.toContain(TREE);
		expect(unheldIds(model)).toEqual([TREE]);
	});

	it("a Workspace among the person's rows stays when its last agent goes; one only on the orchestrator's side does not", () => {
		const model = orchestratorsWorktree();
		model.agentExited(MEMBER);
		model.agentExited(MINE);
		// Managed only: not among the person's rows, so nothing holds it.
		expect(unheldIds(model)).toEqual([TREE]);
		// The person opened it: among their rows, managed or not.
		model.pinWorkspace(TREE);
		expect(unheldIds(model)).toEqual([]);
		model.setWorkspaceManaged(TREE, false);
		expect(unheldIds(model)).toEqual([]);
		// The person closes it from their rows: off their side, closed.
		model.unpinWorkspace(TREE);
		expect(unheldIds(model)).toEqual([TREE]);
	});
});

function harness(initial: string[]) {
	let unheld = initial;
	const timers: { ms: number; run: () => void; cancelled: boolean }[] = [];
	const closed: string[] = [];
	const notes: { line: string; failed: Reason | undefined }[] = [];
	let refuse: string | undefined;
	const closer = new UnheldCloser({
		unheld: () =>
			unheld.map((id) => ({
				id: aWorkspaceId(id),
				label: `ws-${id}`,
			})),
		close: (workspace) => {
			if (refuse !== undefined)
				return Promise.resolve({ problem: bothRead(refuse) });
			closed.push(workspace.id);
			unheld = unheld.filter((id) => id !== workspace.id);
			return Promise.resolve({});
		},
		note: (line, failed) => notes.push({ line, failed }),
		setTimer: (ms, run) => {
			const timer = { ms, run, cancelled: false };
			timers.push(timer);
			return {
				cancel: () => {
					timer.cancelled = true;
				},
			};
		},
	});
	return {
		closer,
		set: (next: string[]) => {
			unheld = next;
		},
		refuse: (why: string | undefined) => {
			refuse = why;
		},
		fire: async () => {
			for (const timer of timers.splice(0)) if (!timer.cancelled) timer.run();
			await new Promise((resolve) => setTimeout(resolve, 0));
		},
		timers,
		closed,
		notes,
	};
}

describe("a Workspace nothing holds", () => {
	it("is closed once it has stayed so for the delay, and said", async () => {
		const h = harness(["a"]);
		h.closer.observe();
		expect(h.timers.map((one) => one.ms)).toEqual([60_000]);
		expect(h.closed).toEqual([]);
		await h.fire();
		expect(h.closed).toEqual(["a"]);
		expect(h.notes).toEqual([
			{
				line: "[workspace.unheld_closed] ws-a: エージェントがいなくなって 60 秒、人のサイドバーにないので閉じた",
				failed: undefined,
			},
		]);
	});

	it("is read again at the end of the delay: held again (an agent started in it), it stays", async () => {
		const h = harness(["a"]);
		h.closer.observe();
		h.set([]);
		await h.fire();
		expect(h.closed).toEqual([]);
	});

	it("is disarmed when it is held again before the delay, and armed afresh after", async () => {
		const h = harness(["a"]);
		h.closer.observe();
		h.set([]);
		h.closer.observe();
		expect(h.timers[0]?.cancelled).toBe(true);
		h.set(["a"]);
		h.closer.observe();
		await h.fire();
		expect(h.closed).toEqual(["a"]);
	});

	it("is observed once however often the projection moves", () => {
		const h = harness(["a"]);
		h.closer.observe();
		h.closer.observe();
		h.closer.observe();
		expect(h.timers).toHaveLength(1);
	});

	it("a refused close (unsaved buffers) is said and not tried again while it stays unheld", async () => {
		const h = harness(["a"]);
		h.refuse("unsaved editors: a.ts");
		h.closer.observe();
		await h.fire();
		expect(h.closed).toEqual([]);
		expect(h.notes.map((one) => one.failed?.shown)).toEqual([
			"ws-a: unsaved editors: a.ts",
		]);
		expect(h.notes[0]?.line).toContain("unsaved editors: a.ts");
		h.closer.observe();
		expect(h.timers).toHaveLength(0);
		// Held again and let go again: tried again.
		h.set([]);
		h.closer.observe();
		h.set(["a"]);
		h.refuse(undefined);
		h.closer.observe();
		await h.fire();
		expect(h.closed).toEqual(["a"]);
	});
});
