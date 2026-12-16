/**
 * An Agent's metadata outlives it under its CLI session: written down as it
 * changes and when it is closed, listed with the session, given back to the
 * Agent that goes on with it, and editable once no Agent runs it. A GUI
 * Agent's session is told when its CLI names it (`sessionNamed`), never
 * asked from the save path (`sweep`).
 */

import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeScratchDir, removeScratchDir } from "../../model/testScratch.js";
import type { AgentMeta } from "../../model/agentMeta.js";
import { SessionMetaFile } from "../agent/conversation/sessionMetaFile.js";
import { SessionMetaKeeper, type KeptAgent } from "./sessionMetaKeeper.js";

let directory: string;
let path: string;

beforeEach(() => {
	directory = makeScratchDir("session-meta-keeper");
	path = join(directory, "session-meta.json");
});

afterEach(() => {
	removeScratchDir(directory);
});

function agent(
	id: string,
	meta: AgentMeta = {},
	overrides: Partial<KeptAgent> = {},
): KeptAgent {
	return {
		id,
		profile: { kind: "claude", args: [] },
		presentation: "gui",
		meta,
		displayName: `Claude ${id}`,
		named: false,
		managed: false,
		...overrides,
	};
}

function keeper(sessions: Record<string, string> = {}) {
	let agents: KeptAgent[] = [];
	const restored: [string, AgentMeta][] = [];
	const managed: string[] = [];
	const asked: string[] = [];
	const made = new SessionMetaKeeper(SessionMetaFile.load(path).index, {
		agents: () => agents,
		sessionOf: (agentId) => {
			asked.push(agentId);
			return Promise.resolve(sessions[agentId]);
		},
		restore: (agentId, meta, isManaged) => {
			restored.push([agentId, meta]);
			if (isManaged) managed.push(agentId);
			agents = agents.map((one) =>
				one.id === agentId ? { ...one, meta, managed: isManaged } : one,
			);
		},
	});
	return {
		keeper: made,
		restored,
		managed,
		asked,
		set: (next: KeptAgent[]) => {
			agents = next;
		},
		/** Agent `agentId`'s CLI names `session`, as its conversation tells it. */
		named: (agentId: string, session: string) => {
			const one = agents.find((each) => each.id === agentId);
			if (one === undefined) throw new Error(`no agent ${agentId}`);
			return made.sessionNamed(one, session);
		},
	};
}

describe("SessionMetaKeeper", () => {
	it("writes down the model an agent was given over its profile's, and only that", async () => {
		const made = new SessionMetaKeeper(SessionMetaFile.load(path).index, {
			agents: () => agents,
			sessionOf: () => {
				throw new Error("a GUI agent's session is told, not asked");
			},
			restore: () => undefined,
			profileArgs: () => ["--model", "opus"],
		});
		let agents: KeptAgent[] = [
			// Chosen over the profile's opus: kept, with nothing else to keep.
			agent(
				"a1",
				{},
				{
					profile: { id: "claude", kind: "claude", args: ["--model", "haiku"] },
				},
			),
			// The profile's own: nothing to write down.
			agent(
				"a2",
				{},
				{
					profile: { id: "claude", kind: "claude", args: ["--model", "opus"] },
				},
			),
		];
		made.sweep();
		made.sessionNamed(agents[0]!, "c-1");
		made.sessionNamed(agents[1]!, "c-2");
		expect(made.index.of("claude", "c-1")).toMatchObject({ model: "haiku" });
		expect(made.index.of("claude", "c-2")).toBeUndefined();
		expect(made.known("claude").get("c-1")).toMatchObject({ model: "haiku" });
		// Closed: still there, for whoever resumes it (read again from disk).
		made.closed(agents[0]!, "c-1");
		agents = [];
		made.sweep();
		expect(SessionMetaFile.load(path).index.of("claude", "c-1")).toMatchObject({
			model: "haiku",
		});
	});

	it("keeps a stopped and then closed agent's metadata with its session", async () => {
		const { keeper: kept, set, named } = keeper();
		set([
			agent("a1", { parent: "orch" }, { named: true, displayName: "Fixer" }),
		]);
		kept.sweep();
		named("a1", "c-1");
		expect(kept.known("claude").get("c-1")).toEqual({
			meta: { parent: "orch" },
			liveAgentId: "a1",
		});
		// Stopped: still an Agent, still written down; closed: still there.
		const stopped = agent(
			"a1",
			{ parent: "orch", state: "done" },
			{
				named: true,
				displayName: "Fixer",
			},
		);
		set([stopped]);
		kept.sweep();
		kept.closed(stopped, "c-1");
		set([]);
		kept.sweep();
		expect(kept.known("claude").get("c-1")).toEqual({
			meta: { parent: "orch", state: "done" },
		});
		// And after a restart of DevHub.
		expect(SessionMetaFile.load(path).index.of("claude", "c-1")).toMatchObject({
			meta: { parent: "orch", state: "done" },
			name: "Fixer",
			named: true,
		});
	});

	it("keeps the managed flag with the session, pairs or none, and gives it back", async () => {
		const { keeper: kept, set, managed, named } = keeper();
		set([agent("a1", {}, { managed: true })]);
		kept.sweep();
		named("a1", "c-1");
		expect(kept.index.of("claude", "c-1")?.managed).toBe(true);
		expect(kept.known("claude").get("c-1")?.managed).toBe(true);
		set([
			agent(
				"a2",
				{},
				{ profile: { kind: "claude", args: ["--resume", "c-1"] } },
			),
		]);
		kept.sweep();
		expect(managed).toEqual(["a2"]);
		expect(kept.resumedIn(agent("a3"), "c-1")).toEqual({
			meta: {},
			managed: true,
		});
	});

	it("gives the pairs back to an agent started on the session, not to one already there", async () => {
		const { keeper: kept, set, restored, named } = keeper();
		set([agent("a1", { parent: "orch" })]);
		kept.sweep();
		named("a1", "c-1");
		kept.closed(agent("a1", { parent: "orch" }), "c-1");
		const resumed = agent(
			"a2",
			{},
			{
				profile: { kind: "claude", args: ["--resume", "c-1"] },
			},
		);
		set([resumed]);
		kept.sweep();
		expect(restored).toEqual([["a2", { parent: "orch" }]]);
		// The restored pairs are what it has now: nothing new is written.
		kept.sweep();
		expect(restored).toHaveLength(1);
		// One the state file had at startup is not given anything.
		const other = keeper();
		other.keeper.seed(["a3"]);
		other.set([
			agent(
				"a3",
				{},
				{ profile: { kind: "claude", args: ["--resume", "c-1"] } },
			),
		]);
		other.keeper.sweep();
		expect(other.restored).toEqual([]);
		// `/resume` inside a GUI agent with no pairs of its own.
		expect(kept.resumedIn(agent("a4"), "c-1")).toEqual({
			meta: { parent: "orch" },
			managed: false,
		});
		expect(kept.resumedIn(agent("a5", { k: "v" }), "c-1")).toBeUndefined();
	});

	it("asks no GUI agent's session from the save path: its CLI's naming writes it, once", async () => {
		const { keeper: kept, set, named, asked } = keeper();
		set([agent("a1", { parent: "orch" }, { managed: true })]);
		// Saves before its CLI has named a session: nothing asked, nothing kept.
		kept.sweep();
		kept.sweep();
		set([agent("a1", { parent: "orch", state: "working" }, { managed: true })]);
		kept.sweep();
		await kept.settled();
		expect(asked).toEqual([]);
		expect(kept.index.records).toEqual([]);
		// Its CLI names it: written down then, with what it has now.
		expect(named("a1", "c-1")).toBe(true);
		expect(kept.index.of("claude", "c-1")).toMatchObject({
			meta: { parent: "orch", state: "working" },
			managed: true,
		});
		expect(kept.sessionKnown("a1")).toBe("c-1");
		// Told again (a model change in the same session): nothing new.
		expect(named("a1", "c-1")).toBe(false);
		// `/resume` to another session: that one is its session from now on.
		expect(named("a1", "c-2")).toBe(true);
		expect(kept.sessionKnown("a1")).toBe("c-2");
		expect(kept.index.of("claude", "c-2")).toMatchObject({
			meta: { parent: "orch", state: "working" },
		});
	});

	it("reads a terminal agent's session from its processes once per change, not again on a later save", async () => {
		const { keeper: kept, set, asked } = keeper();
		const terminal = (meta: AgentMeta) =>
			agent("t1", meta, { presentation: "tui" });
		set([terminal({ parent: "orch" })]);
		kept.sweep();
		await kept.settled();
		// None read (its CLI has written none yet): its close asks again.
		kept.sweep();
		await kept.settled();
		expect(asked).toEqual(["t1"]);
		// Its pairs changed: asked once more.
		set([terminal({ parent: "orch", state: "done" })]);
		kept.sweep();
		await kept.settled();
		expect(asked).toEqual(["t1", "t1"]);
	});

	it("keeps the session its CLI named over the one its record resumed", () => {
		const { keeper: kept, set, named } = keeper();
		set([
			agent(
				"a1",
				{ k: "v" },
				{ profile: { kind: "claude", args: ["--resume", "c-1"] } },
			),
		]);
		kept.sweep();
		expect(kept.sessionKnown("a1")).toBe("c-1");
		named("a1", "c-2");
		kept.sweep();
		expect(kept.sessionKnown("a1")).toBe("c-2");
	});

	it("edits a stopped session's pairs, and refuses one an agent runs", async () => {
		const { keeper: kept, set } = keeper({ live: "c-live" });
		set([agent("live")]);
		await expect(
			kept.set("claude", "c-old", "role", "reviewer", "Old"),
		).resolves.toEqual({
			role: "reviewer",
		});
		expect(kept.index.of("claude", "c-old")).toMatchObject({
			name: "Old",
			named: true,
		});
		await expect(
			kept.set("claude", "c-old", "role", undefined),
		).resolves.toEqual({});
		expect(kept.index.of("claude", "c-old")).toBeUndefined();
		await expect(kept.set("claude", "c-old", "1bad", "x")).rejects.toThrow(
			/not a metadata key/,
		);
		await expect(kept.set("claude", "c-live", "k", "v")).rejects.toThrow(
			/agent live's, running now: use 'agent meta live'/,
		);
		await expect(kept.set("shell", "s", "k", "v")).rejects.toThrow(
			/no metadata/,
		);
	});
});
