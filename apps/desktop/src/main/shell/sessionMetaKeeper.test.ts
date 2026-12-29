/**
 * An Agent's metadata outlives it under its CLI session: written down as it
 * changes and when it is closed, listed with the session, given back to the
 * Agent that goes on with it, and editable once no Agent runs it. An
 * Agent's session is told when its CLI names it (`sessionNamed`), never
 * asked from the save path (`sweep`).
 */

import { sessionId, type SessionId, type AgentId } from "../../model/ids.js";
import type { Agent } from "../../model/agent.js";
import { anAgentId, aSessionId } from "../../model/ids.testKit.js";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import type { AgentMeta } from "../../model/agentMeta.js";
import { SessionMetaFile } from "../agent/conversation/sessionMetaFile.js";
import { agentAs } from "../../model/agents.testKit.js";
import { SessionMetaKeeper } from "./sessionMetaKeeper.js";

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
	id: AgentId,
	meta: AgentMeta = {},
	overrides: {
		readonly name?: string;
		readonly named?: boolean;
		readonly managed?: boolean;
		readonly args?: readonly string[];
	} = {},
): Agent {
	return agentAs({
		id,
		meta,
		name: `Claude ${id}`,
		named: false,
		managed: false,
		...overrides,
	});
}

function keeper(sessions: Record<string, SessionId> = {}) {
	let agents: Agent[] = [];
	const restored: [string, AgentMeta][] = [];
	const managed: string[] = [];
	const renamed: [string, string][] = [];
	const asked: string[] = [];
	const runs = (agentId: AgentId, session: SessionId) => {
		agents.find((one) => one.id === agentId)?.setSession(session);
	};
	const made = new SessionMetaKeeper(SessionMetaFile.load(path).index, {
		agents: () => agents,
		runs,
		sessionOf: (agentId) => {
			asked.push(agentId);
			return Promise.resolve(sessions[agentId]);
		},
		giveBack: (agentId, { name, meta, managed: isManaged }) => {
			if (name !== undefined) renamed.push([agentId, name]);
			restored.push([agentId, meta]);
			if (isManaged) managed.push(agentId);
			const one = agents.find((each) => each.id === agentId);
			for (const [key, value] of Object.entries(meta)) one?.setMeta(key, value);
			one?.setManaged(isManaged);
		},
	});
	return {
		keeper: made,
		restored,
		managed,
		renamed,
		asked,
		/** The session Agent `agentId` runs. */
		session: (agentId: AgentId) =>
			agents.find((one) => one.id === agentId)?.session,
		set: (next: Agent[]) => {
			agents = next;
		},
		/** Agent `agentId`'s CLI names `session`, as its conversation tells it. */
		named: (agentId: AgentId, session: SessionId) => {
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
			runs: (id, session) => {
				agents.find((one) => one.id === id)?.setSession(session);
			},
			sessionOf: () => {
				throw new Error("a GUI agent's session is told, not asked");
			},
			giveBack: () => undefined,
			profileArgs: () => ["--model", "opus"],
		});
		let agents: Agent[] = [
			// Chosen over the profile's opus: kept, with nothing else to keep.
			agent(
				anAgentId("a1"),
				{},
				{
					args: ["--model", "haiku"],
				},
			),
			// The profile's own: nothing to write down.
			agent(
				anAgentId("a2"),
				{},
				{
					args: ["--model", "opus"],
				},
			),
		];
		made.sweep();
		made.sessionNamed(agents[0]!, sessionId("c-1"));
		made.sessionNamed(agents[1]!, sessionId("c-2"));
		expect(
			made.index.of({ cli: "claude", session: sessionId("c-1") }),
		).toMatchObject({
			model: "haiku",
		});
		expect(
			made.index.of({ cli: "claude", session: sessionId("c-2") }),
		).toBeUndefined();
		expect(made.known("claude").get(aSessionId("c-1"))).toMatchObject({
			model: "haiku",
		});
		// Closed: still there, for whoever resumes it (read again from disk).
		made.closed(agents[0]!, sessionId("c-1"));
		agents = [];
		made.sweep();
		expect(
			SessionMetaFile.load(path).index.of({
				cli: "claude",
				session: sessionId("c-1"),
			}),
		).toMatchObject({
			model: "haiku",
		});
	});

	it("keeps a stopped and then closed agent's metadata with its session", async () => {
		const { keeper: kept, set, named } = keeper();
		set([
			agent(
				anAgentId("a1"),
				{ parent: "orch" },
				{ named: true, name: "Fixer" },
			),
		]);
		kept.sweep();
		named(anAgentId("a1"), sessionId("c-1"));
		expect(kept.known("claude").get(aSessionId("c-1"))).toEqual({
			name: "Fixer",
			meta: { parent: "orch" },
			liveAgentId: "a1",
		});
		// Stopped: still an Agent, still written down; closed: still there.
		const stopped = agent(
			anAgentId("a1"),
			{ parent: "orch", state: "done" },
			{
				named: true,
				name: "Fixer",
			},
		);
		set([stopped]);
		kept.sweep();
		kept.closed(stopped, sessionId("c-1"));
		set([]);
		kept.sweep();
		expect(kept.known("claude").get(aSessionId("c-1"))).toEqual({
			name: "Fixer",
			meta: { parent: "orch", state: "done" },
		});
		// And after a restart of DevHub.
		expect(
			SessionMetaFile.load(path).index.of({
				cli: "claude",
				session: sessionId("c-1"),
			}),
		).toMatchObject({
			meta: { parent: "orch", state: "done" },
			name: "Fixer",
			named: true,
		});
	});

	it("keeps the managed flag with the session, pairs or none, and gives it back", async () => {
		const { keeper: kept, set, managed, named } = keeper();
		set([agent(anAgentId("a1"), {}, { managed: true })]);
		kept.sweep();
		named(anAgentId("a1"), sessionId("c-1"));
		expect(
			kept.index.of({ cli: "claude", session: sessionId("c-1") })?.managed,
		).toBe(true);
		expect(kept.known("claude").get(aSessionId("c-1"))?.managed).toBe(true);
		set([agent(anAgentId("a2"), {}, { args: ["--resume", "c-1"] })]);
		kept.sweep();
		expect(managed).toEqual(["a2"]);
		kept.resumedIn(agent(anAgentId("a3")), sessionId("c-1"));
		expect(managed).toEqual(["a2", "a3"]);
	});

	it("gives the pairs back to an agent started on the session, not to one already there", async () => {
		const { keeper: kept, set, restored, named } = keeper();
		set([agent(anAgentId("a1"), { parent: "orch" })]);
		kept.sweep();
		named(anAgentId("a1"), sessionId("c-1"));
		kept.closed(agent(anAgentId("a1"), { parent: "orch" }), sessionId("c-1"));
		const resumed = agent(
			anAgentId("a2"),
			{},
			{
				args: ["--resume", "c-1"],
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
		other.keeper.seed([anAgentId("a3")]);
		other.set([agent(anAgentId("a3"), {}, { args: ["--resume", "c-1"] })]);
		other.keeper.sweep();
		expect(other.restored).toEqual([]);
		// `/resume` inside a GUI agent with no pairs of its own.
		kept.resumedIn(agent(anAgentId("a4")), sessionId("c-1"));
		kept.resumedIn(agent(anAgentId("a5"), { k: "v" }), sessionId("c-1"));
		expect(restored).toEqual([
			["a2", { parent: "orch" }],
			["a4", { parent: "orch" }],
		]);
	});

	it("does not give back the mark of a session DevHub ran for itself", () => {
		const { keeper: kept, set, restored } = keeper();
		const own = agent(anAgentId("a1"), { purpose: "delivery", parent: "orch" });
		set([own]);
		kept.sweep();
		kept.sessionNamed(own, sessionId("c-1"));
		kept.closed(own, sessionId("c-1"));
		set([agent(anAgentId("a2"), {}, { args: ["--resume", "c-1"] })]);
		kept.sweep();
		kept.resumedIn(agent(anAgentId("a3")), sessionId("c-1"));
		expect(restored).toEqual([
			["a2", { parent: "orch" }],
			["a3", { parent: "orch" }],
		]);
	});

	it("asks no agent's session from the save path: its CLI's naming writes it, once", () => {
		const { keeper: kept, set, named, asked, session } = keeper();
		set([agent(anAgentId("a1"), { parent: "orch" }, { managed: true })]);
		// Saves before its CLI has named a session: nothing asked, nothing kept.
		kept.sweep();
		kept.sweep();
		set([
			agent(
				anAgentId("a1"),
				{ parent: "orch", state: "working" },
				{ managed: true },
			),
		]);
		kept.sweep();
		expect(asked).toEqual([]);
		expect(kept.index.records).toEqual([]);
		// Its CLI names it: written down then, with what it has now.
		expect(named(anAgentId("a1"), sessionId("c-1"))).toBe(true);
		expect(
			kept.index.of({ cli: "claude", session: sessionId("c-1") }),
		).toMatchObject({
			meta: { parent: "orch", state: "working" },
			managed: true,
		});
		expect(session(anAgentId("a1"))).toBe("c-1");
		// Told again (a model change in the same session): nothing new.
		expect(named(anAgentId("a1"), sessionId("c-1"))).toBe(false);
		// `/resume` to another session: that one is its session from now on.
		expect(named(anAgentId("a1"), sessionId("c-2"))).toBe(true);
		expect(session(anAgentId("a1"))).toBe("c-2");
		expect(
			kept.index.of({ cli: "claude", session: sessionId("c-2") }),
		).toMatchObject({
			meta: { parent: "orch", state: "working" },
		});
	});

	it("keeps the session its CLI named over the one its record resumed", () => {
		const { keeper: kept, set, named, session } = keeper();
		set([agent(anAgentId("a1"), { k: "v" }, { args: ["--resume", "c-1"] })]);
		kept.sweep();
		expect(session(anAgentId("a1"))).toBe("c-1");
		named(anAgentId("a1"), sessionId("c-2"));
		kept.sweep();
		expect(session(anAgentId("a1"))).toBe("c-2");
	});

	it("edits a stopped session's pairs, and refuses one an agent runs", async () => {
		const { keeper: kept, set } = keeper({ live: sessionId("c-live") });
		set([agent(anAgentId("live"))]);
		await expect(
			kept.set("claude", sessionId("c-old"), "role", "reviewer"),
		).resolves.toEqual({
			role: "reviewer",
		});
		await expect(
			kept.set("claude", sessionId("c-old"), "role", undefined),
		).resolves.toEqual({});
		expect(
			kept.index.of({ cli: "claude", session: sessionId("c-old") }),
		).toBeUndefined();
		await expect(
			kept.set("claude", sessionId("c-old"), "1bad", "x"),
		).rejects.toThrow(/メタデータのキーにできません/);
		await expect(
			kept.set("claude", sessionId("c-live"), "k", "v"),
		).rejects.toThrow(/agent live's, running now: use 'agent meta live'/);
		await expect(kept.set("custom", sessionId("s"), "k", "v")).rejects.toThrow(
			/no metadata/,
		);
	});

	it("writes a person's name down for the session, on the save and again once renamed, and none for a label", () => {
		const { keeper: kept, set, named } = keeper();
		const resumed = { args: ["--resume", "c-1"] };
		set([
			agent(anAgentId("a1"), {}, { ...resumed, name: "review", named: true }),
			agent(anAgentId("a2")),
		]);
		kept.sweep();
		named(anAgentId("a2"), sessionId("c-2"));
		const of = (session: string) =>
			kept.index.of({ cli: "claude", session: sessionId(session) });
		expect(of("c-1")).toMatchObject({ name: "review", named: true });
		expect(of("c-2")).toBeUndefined();
		set([
			agent(anAgentId("a1"), {}, { ...resumed, name: "release", named: true }),
		]);
		kept.sweep();
		expect(of("c-1")).toMatchObject({ name: "release", named: true });
	});

	it("gives a name back to an agent started since, whatever pairs it has, and never writes a label over it", () => {
		const { keeper: kept, set, renamed, restored, named } = keeper();
		const reviewed = agent(
			anAgentId("a1"),
			{},
			{ name: "review", named: true },
		);
		kept.closed(reviewed, sessionId("c-1"));
		kept.closed(reviewed, sessionId("c-2"));
		kept.closed(reviewed, sessionId("c-3"));
		// One DevHub started with, on a session a person named and unnamed.
		const seeded = agent(
			anAgentId("a2"),
			{ k: "v" },
			{ args: ["--resume", "c-1"] },
		);
		kept.seed([anAgentId("a2")]);
		const since = agent(
			anAgentId("a3"),
			{ k: "v" },
			{ args: ["--resume", "c-2"] },
		);
		const mine = agent(anAgentId("a4"), {}, { name: "mine", named: true });
		set([seeded, since, mine]);
		kept.sweep();
		kept.sweep();
		expect(renamed).toEqual([["a3", "review"]]);
		expect(restored).toEqual([["a3", {}]]);
		const name = (session: string) =>
			kept.index.of({ cli: "claude", session: sessionId(session) })?.name;
		expect([name("c-1"), name("c-2")]).toEqual(["review", "review"]);
		// `/resume` in one a person named: its own name goes with the session.
		named(anAgentId("a4"), sessionId("c-9"));
		named(anAgentId("a4"), sessionId("c-3"));
		kept.resumedIn(mine, sessionId("c-3"));
		expect(renamed).toHaveLength(1);
		expect(name("c-3")).toBe("mine");
	});

	it("gives an agent back what `/resume` went on with, though its CLI named the session first", () => {
		const { keeper: kept, set, renamed, restored, named } = keeper();
		kept.closed(
			agent(anAgentId("a1"), { role: "x" }, { name: "review", named: true }),
			sessionId("c-1"),
		);
		const other = agent(anAgentId("a2"));
		set([other]);
		kept.sweep();
		named(anAgentId("a2"), sessionId("c-2"));
		named(anAgentId("a2"), sessionId("c-1"));
		kept.resumedIn(other, sessionId("c-1"));
		expect(renamed.at(0)).toEqual(["a2", "review"]);
		expect(restored.at(0)).toEqual(["a2", { role: "x" }]);
		expect(
			kept.index.of({ cli: "claude", session: sessionId("c-1") }),
		).toMatchObject({
			meta: { role: "x" },
			name: "review",
		});
	});

	it("writes the name of an agent a person named over the session `/resume` went on with, and keeps its pairs", () => {
		const { keeper: kept, set, restored, named } = keeper();
		kept.closed(
			agent(anAgentId("a1"), { role: "x" }, { name: "review", named: true }),
			sessionId("c-1"),
		);
		const mine = agent(anAgentId("a2"), {}, { name: "mine", named: true });
		set([mine]);
		kept.sweep();
		named(anAgentId("a2"), sessionId("c-2"));
		named(anAgentId("a2"), sessionId("c-1"));
		expect(restored).toEqual([["a2", { role: "x" }]]);
		expect(
			kept.index.of({ cli: "claude", session: sessionId("c-1") }),
		).toMatchObject({
			meta: { role: "x" },
			name: "mine",
		});
	});

	it("keeps a stopped session's name when its last pair is taken away", async () => {
		const { keeper: kept } = keeper();
		const reviewed = agent(
			anAgentId("a1"),
			{ role: "x" },
			{ name: "review", named: true },
		);
		kept.closed(reviewed, sessionId("c-1"));
		await kept.set("claude", sessionId("c-1"), "role", undefined);
		expect(kept.known("claude").get(aSessionId("c-1"))).toEqual({
			name: "review",
			meta: {},
		});
	});
});
