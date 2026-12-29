import { loopTurn } from "../../model/waiting.testKit.js";
import { type AgentId, sessionId } from "../../model/ids.js";
import {
	aPendingMessage,
	aUserEntry,
	anAssistantEntry,
	aTurnEndEntry,
} from "../../model/conversation.testKit.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import type { Wording } from "../../model/notice.js";
import { describe, expect, it, vi } from "vitest";
import {
	EMPTY_TRANSCRIPT,
	entryId,
	pendingId,
	type PendingMessage,
	type Transcript,
	type TranscriptEntry,
} from "../../model/conversation.js";
import { memoryRecords } from "../agent/conversation/limitResume.testKit.js";
import { HeldRecord } from "../agent/conversation/heldRecord.js";
import type { Agent } from "../../model/agent.js";
import { agentAs, type AgentSaid } from "../../model/agents.testKit.js";
import { agentAtPrompt } from "../../model/agentStatus.js";
import { SILENT_TURN_MS } from "../../model/memberState.js";
import { emptyGroup, groupStep, type GroupState } from "../../model/group.js";
import { GroupService } from "./groupService.js";
import { groupsInMemory } from "./groupStore.js";

/** Between two rounds. */
const ROUND_MS = 1_000;

/**
 * The agents a group reads, their conversations, and what is held for them,
 * run round by round: words go only to an agent at its prompt; written, they
 * become the turn the test says.
 */
class World {
	readonly #held = new Map<string, HeldRecord>();
	readonly #disk = memoryRecords<readonly PendingMessage[]>();
	readonly #said = new Map<string, AgentSaid>();
	/** Those that are the orchestrator's. */
	readonly orchestrators = new Set<string>();
	readonly transcripts = new Map<string, TranscriptEntry[]>();
	/** The Agents whose CLI refused the group's message, held again since. */
	readonly heldAgain = new Set<string>();
	readonly writes: {
		agentId: AgentId;
		text: string;
		origin: string;
	}[] = [];
	readonly failures: Wording[] = [];
	/** What each member answers to its next group message: words, a failure, or nothing yet. */
	readonly replies = new Map<string, string | "interrupted" | "hold">();
	readonly store = groupsInMemory();
	readonly network = { away: false, backAt: undefined as number | undefined };
	now = 1_000_000;
	#written = 0;
	service: GroupService;

	constructor(members: readonly string[] = []) {
		for (const id of members) this.add(id);
		this.service = this.start();
	}

	held(agentId: AgentId): HeldRecord {
		const held = this.#held.get(agentId) ?? new HeldRecord(this.#disk, agentId);
		this.#held.set(agentId, held);
		return held;
	}

	start(): GroupService {
		return new GroupService(
			{
				agents: () => this.agents,
				orchestrators: (agent) => this.orchestrators.has(agent.id),
				network: this.network,
				workspaceName: (id) => (id === "w" ? "app" : undefined),
				transcript: async (agentId) => this.transcript(agentId),
				queue: (agentId, text, settled) =>
					this.held(agentId).say({ text, origin: "group", settled }).id,
				withdraw: (agentId, id) => {
					this.held(agentId).withdraw(id);
				},
				failed: (said) => {
					this.failures.push(said);
				},
				changed: () => {},
				budget: () => 2,
				now: () => this.now,
				random: () => 0.5,
			},
			this.store,
		);
	}

	get agents(): readonly Agent[] {
		return [...this.#said.values()].map(agentAs);
	}

	gone(id: string): void {
		this.#said.delete(id);
	}

	add(id: string, over: Partial<AgentSaid> = {}): void {
		this.#said.set(id, {
			id: anAgentId(id),
			name: id,
			workspaceId: aWorkspaceId("w"),
			status: "idle",
			modelContext: { session: sessionId("s"), compactions: 0 },
			...over,
		});
		this.transcripts.set(id, []);
	}

	set(id: string, over: Partial<AgentSaid>): void {
		this.#said.set(id, { ...this.#said.get(id)!, ...over });
	}

	transcript(agentId: AgentId): Transcript {
		return {
			...EMPTY_TRANSCRIPT,
			state: { phase: "ready", turn: "none" },
			entries: this.transcripts.get(agentId) ?? [],
			pending: this.heldAgain.has(agentId)
				? [
						aPendingMessage({
							id: pendingId("again"),
							text: "",
							state: { kind: "waiting" },
							devhub: { origin: "group" },
						}),
					]
				: [],
		};
	}

	/**
	 * One reconcile round: each agent's due words written into its
	 * conversation (and its turn run as `replies` says), then the group reads
	 * the agents.
	 */
	async round(): Promise<void> {
		for (const agent of this.agents.values()) {
			const [due] = this.held(agent.id).messages;
			if (due === undefined || !agentAtPrompt(agent.status)) continue;
			this.#written += 1;
			this.writes.push({
				agentId: agent.id,
				text: due.text,
				origin: due.devhub!.origin,
			});
			const entries = this.transcripts.get(agent.id)!;
			const n = String(entries.length);
			entries.push(
				aUserEntry({
					id: entryId(`${agent.id}-u${n}`),
					text: due.text,
					origin: due.devhub!.origin,
					rewindable: true,
					send: `${agent.id}-s${n}`,
				}),
			);
			const reply = this.replies.get(agent.id);
			if (reply !== "hold") {
				entries.push(
					anAssistantEntry({
						id: entryId(`${agent.id}-a${n}`),
						blocks: [
							{
								kind: "text",
								markdown:
									reply === "interrupted"
										? "half"
										: (reply ?? `${agent.id} says`),
							},
						],
					}),
					aTurnEndEntry({
						id: entryId(`${agent.id}-e${n}`),
						outcome: reply === "interrupted" ? "interrupted" : "completed",
					}),
				);
			} else this.set(agent.id, { status: "working" });
			this.set(agent.id, { written: this.#written });
			this.held(agent.id).keep([], [{ id: due.id, written: this.#written }]);
		}
		this.service.observe();
		await loopTurn();
	}

	/** Rounds until the floor is free (or `limit` rounds). */
	async settle(limit = 40): Promise<void> {
		for (let at = 0; at < limit; at += 1) {
			this.now += ROUND_MS;
			await this.round();
			if (this.service.state(aWorkspaceId("w")).floor === undefined) return;
		}
	}

	writesTo(agentId: AgentId): string[] {
		return this.writes
			.filter((one) => one.agentId === agentId)
			.map((one) => one.text);
	}
}

describe("the group service", () => {
	it("(10) has its words held for the member with origin group, never interrupting, and waits while the member is at work or asking", async () => {
		const world = new World(["a", "b"]);
		world.service.join(aWorkspaceId("w"), anAgentId("a"));
		world.service.join(aWorkspaceId("w"), anAgentId("b"));
		world.set("a", { status: "working" });
		world.service.send(aWorkspaceId("w"), "@a hello");
		for (let at = 0; at < 5; at += 1) {
			world.now += ROUND_MS;
			await world.round();
		}
		expect(world.writes).toEqual([]);
		expect(world.service.wire(aWorkspaceId("w")).floor).toMatchObject({
			handle: "a",
			state: "busy",
			skippable: true,
		});
		world.set("a", { status: "waiting" });
		await world.settle(3);
		expect(world.writes).toEqual([]);
		world.set("a", { status: "idle" });
		await world.settle();
		expect(world.writes).toHaveLength(1);
		expect(world.writes[0]).toMatchObject({
			agentId: "a",
			origin: "group",
		});
		expect(world.service.state(aWorkspaceId("w")).log.at(-1)).toMatchObject({
			kind: "said",
			handle: "a",
			text: "a says",
		});
	});

	it("(11) is lazy: b's 発言 writes nothing to a, and reaches a whole in its next turn", async () => {
		const world = new World(["a", "b"]);
		world.service.join(aWorkspaceId("w"), anAgentId("a"));
		world.service.join(aWorkspaceId("w"), anAgentId("b"));
		const answer = "b's long answer ".repeat(500).trim();
		world.replies.set("b", answer);
		world.service.send(aWorkspaceId("w"), "@b only you");
		await world.settle();
		expect(world.writesTo(anAgentId("a"))).toEqual([]);
		expect(world.writesTo(anAgentId("b"))).toHaveLength(1);
		world.service.send(aWorkspaceId("w"), "@a now you");
		await world.settle();
		const [toA] = world.writesTo(anAgentId("a"));
		expect(toA!.split(answer)).toHaveLength(2);
		expect(toA).toContain("only you");
	});

	it("(16) refuses a terminal and an agent of the orchestrator's as a member", () => {
		const world = new World(["a"]);
		world.add("t", { presentation: "tui" });
		world.add("m");
		world.orchestrators.add("m");
		expect(() => world.service.join(aWorkspaceId("w"), anAgentId("t"))).toThrow(
			/ターミナル \(TUI\)/u,
		);
		expect(() => world.service.join(aWorkspaceId("w"), anAgentId("m"))).toThrow(
			/Orchestrator/u,
		);
		expect(
			world.service
				.wire(aWorkspaceId("w"))
				.others.map((one) => [one.agentId, one.refusal !== undefined]),
		).toEqual([
			["a", false],
			["t", true],
			["m", true],
		]);
	});

	it("refuses agent send between two members, and only between them", () => {
		const world = new World(["a", "b", "c"]);
		world.service.join(aWorkspaceId("w"), anAgentId("a"));
		world.service.join(aWorkspaceId("w"), anAgentId("b"));
		expect(world.service.sendRefusal(anAgentId("a"), anAgentId("b"))).toMatch(
			/group ask/u,
		);
		expect(
			world.service.sendRefusal(anAgentId("a"), anAgentId("c")),
		).toBeUndefined();
		expect(
			world.service.sendRefusal(anAgentId("c"), anAgentId("a")),
		).toBeUndefined();
		expect(
			world.service.sendRefusal(undefined, anAgentId("a")),
		).toBeUndefined();
	});

	it("give a message with no mention to nobody, and @全員 to every member in a drawn order", () => {
		const world = new World(["a", "b", "c"]);
		for (const id of ["a", "b", "c"])
			world.service.join(aWorkspaceId("w"), anAgentId(id));
		world.service.send(aWorkspaceId("w"), "ひとりごと");
		expect(world.service.state(aWorkspaceId("w")).floor).toBeUndefined();
		expect(world.service.state(aWorkspaceId("w")).log.at(-1)).toMatchObject({
			kind: "person",
			to: [],
			drawn: false,
		});
		world.service.send(aWorkspaceId("w"), "@全員 どう思う？");
		const { floor, queue } = world.service.state(aWorkspaceId("w"));
		expect([floor!.agentId, ...queue.map((one) => one.agentId)].sort()).toEqual(
			["a", "b", "c"],
		);
	});

	it("logs and refuses a mention of no member, and sends nothing", async () => {
		const world = new World(["a"]);
		world.service.join(aWorkspaceId("w"), anAgentId("a"));
		expect(() => world.service.send(aWorkspaceId("w"), "@zed hi")).toThrow(
			/@zed はメンバーではない/u,
		);
		await world.settle(2);
		expect(world.writes).toEqual([]);
		expect(world.service.state(aWorkspaceId("w")).log.at(-1)).toMatchObject({
			kind: "note",
		});
	});

	it("(13) a member that ends mid-turn: logged, said, and the floor moves on", async () => {
		const world = new World(["a", "b"]);
		world.service.join(aWorkspaceId("w"), anAgentId("a"));
		world.service.join(aWorkspaceId("w"), anAgentId("b"));
		world.replies.set("a", "hold");
		world.service.send(aWorkspaceId("w"), "@a @b both");
		await world.settle(3);
		expect(world.service.state(aWorkspaceId("w")).floor?.agentId).toBe("a");
		world.gone("a");
		await world.settle();
		expect(world.failures.map((one) => one.technical).join()).toMatch(
			/left during its turn/u,
		);
		expect(world.writesTo(anAgentId("b"))).toHaveLength(1);
		expect(
			world.service.state(aWorkspaceId("w")).members.map((one) => one.handle),
		).toEqual(["b"]);
	});

	it("(9) an interrupted turn and one never taken fail: a note and a notice, its cursor kept, the floor on", async () => {
		const world = new World(["a", "b"]);
		world.service.join(aWorkspaceId("w"), anAgentId("a"));
		world.service.join(aWorkspaceId("w"), anAgentId("b"));
		world.replies.set("a", "interrupted");
		world.service.send(aWorkspaceId("w"), "@a @b q");
		await world.settle();
		expect(world.failures.at(0)?.technical).toBe("its turn ended interrupted");
		expect(
			world.service
				.state(aWorkspaceId("w"))
				.members.find((one) => one.handle === "a")?.cursor,
		).toBe(1);
		expect(world.writesTo(anAgentId("b"))).toHaveLength(1);
		// Silent: written, never taken for SILENT_TURN_MS.
		world.replies.set("a", "hold");
		world.service.send(aWorkspaceId("w"), "@a again");
		await world.settle(2);
		world.set("a", { status: "idle", silentSince: world.now });
		// Not while the network is away, nor until it has been back as long.
		world.network.away = true;
		world.now += SILENT_TURN_MS;
		await world.round();
		expect(world.failures).toHaveLength(1);
		world.network.away = false;
		world.network.backAt = world.now;
		await world.round();
		expect(world.failures).toHaveLength(1);
		world.now += SILENT_TURN_MS;
		await world.round();
		expect(world.failures.at(-1)?.technical).toMatch(
			/has not taken the group's message/u,
		);
		expect(world.service.state(aWorkspaceId("w")).floor).toBeUndefined();
	});
});

describe("after a restart of DevHub (12)", () => {
	/** A group whose floor `a` holds at `stage`, kept as a store would keep it. */
	function kept(stage: "queued" | "written"): GroupState {
		let state = emptyGroup(2);
		const at = (input: Parameters<typeof groupStep>[1]) => {
			state = groupStep(state, input, 1).state;
		};
		at({ kind: "join", agentId: anAgentId("a"), handle: "a", cli: "claude" });
		at({ kind: "join", agentId: anAgentId("b"), handle: "b", cli: "claude" });
		at({ kind: "person", text: "q", order: [anAgentId("a")], drawn: false });
		if (stage === "written")
			at({
				kind: "written",
				agentId: anAgentId("a"),
				receipt: 7,
				context: "s:0",
			});
		return JSON.parse(JSON.stringify(state)) as GroupState;
	}

	function restarted(stage: "queued" | "written"): World {
		const world = new World(["a", "b"]);
		world.store.kept.set(aWorkspaceId("w"), kept(stage));
		world.service = world.start();
		return world;
	}

	/** The message the floor's turn had, as it would be in `a`'s journal. */
	function journal(world: World, ended: boolean): void {
		const text = "[グループ #1–#3] 前にあなたに届いてからの会話です (古い順)。";
		const entries = world.transcripts.get("a")!;
		entries.push(
			aUserEntry({ id: entryId("u"), text, origin: "group", rewindable: true }),
		);
		if (ended)
			entries.push(
				anAssistantEntry({
					id: entryId("x"),
					blocks: [{ kind: "text", markdown: "done before" }],
				}),
				aTurnEndEntry({ id: entryId("e"), outcome: "completed" }),
			);
	}

	it("logs a turn that ended once", async () => {
		const world = restarted("written");
		journal(world, true);
		await world.round();
		await world.round();
		const said = world.service
			.state(aWorkspaceId("w"))
			.log.filter((entry) => entry.kind === "said");
		expect(said).toEqual([
			expect.objectContaining({ handle: "a", text: "done before" }),
		]);
		expect(world.writes).toEqual([]);
	});

	it("waits on a turn still running", async () => {
		const world = restarted("written");
		journal(world, false);
		world.set("a", { status: "working" });
		await world.round();
		await world.round();
		expect(world.service.state(aWorkspaceId("w")).floor?.agentId).toBe("a");
		world.set("a", { status: "idle" });
		await world.round();
		expect(world.service.state(aWorkspaceId("w")).floor?.agentId).toBe("a");
		expect(world.writes).toEqual([]);
		expect(world.failures).toEqual([]);
	});

	it("hears a turn that ended with something left running in the background", async () => {
		const world = restarted("written");
		journal(world, true);
		world.set("a", { status: "background" });
		await world.round();
		await world.round();
		expect(world.service.state(aWorkspaceId("w")).log.at(-1)).toMatchObject({
			kind: "said",
			handle: "a",
			text: "done before",
		});
	});

	it("sends once what never arrived", async () => {
		const world = restarted("queued");
		await world.settle();
		await world.settle();
		expect(world.writesTo(anAgentId("a"))).toHaveLength(1);
		expect(world.service.state(aWorkspaceId("w")).log.at(-1)).toMatchObject({
			kind: "said",
			handle: "a",
		});
	});

	it("waits on a message its CLI refused, which is held again, and fails once it is taken back", async () => {
		const world = restarted("written");
		world.heldAgain.add("a");
		await world.settle(3);
		expect(world.service.state(aWorkspaceId("w")).floor?.agentId).toBe("a");
		expect(world.failures).toEqual([]);
		world.heldAgain.clear();
		await world.settle(3);
		expect(world.writes).toEqual([]);
		expect(world.service.state(aWorkspaceId("w")).floor).toBeUndefined();
	});

	it("does not send again what it cannot tell arrived, and says so", async () => {
		const world = restarted("written");
		await world.settle();
		expect(world.writes).toEqual([]);
		expect(world.failures.at(-1)?.technical).toMatch(
			/cannot tell whether it arrived/u,
		);
		expect(world.service.state(aWorkspaceId("w")).floor).toBeUndefined();
	});
});

describe("Agents put together", () => {
	it("join all or none", () => {
		const world = new World(["a", "b"]);
		world.add("t", { presentation: "tui" });
		expect(() =>
			world.service.joinTogether(aWorkspaceId("w"), [
				anAgentId("a"),
				anAgentId("t"),
			]),
		).toThrow(/ターミナル/u);
		expect(world.service.state(aWorkspaceId("w")).members).toEqual([]);
		world.service.joinTogether(aWorkspaceId("w"), [
			anAgentId("a"),
			anAgentId("b"),
		]);
		expect(
			world.service.state(aWorkspaceId("w")).members.map((one) => one.agentId),
		).toEqual(["a", "b"]);
	});

	it("are taken out as if they had never joined, the log without a line of it", () => {
		const world = new World(["a", "b", "c"]);
		const { takeOut } = world.service.joinTogether(aWorkspaceId("w"), [
			anAgentId("a"),
			anAgentId("b"),
		]);
		expect(takeOut()).toBe(true);
		expect(world.service.state(aWorkspaceId("w")).members).toEqual([]);
		expect(world.store.kept.has(aWorkspaceId("w"))).toBe(false);
		// Into a group that is there: it is as it was, on disk too.
		world.service.join(aWorkspaceId("w"), anAgentId("a"));
		const before = world.service.state(aWorkspaceId("w"));
		expect(
			world.service
				.joinTogether(aWorkspaceId("w"), [anAgentId("b"), anAgentId("c")])
				.takeOut(),
		).toBe(true);
		expect(world.service.state(aWorkspaceId("w"))).toBe(before);
		expect(world.store.kept.get(aWorkspaceId("w"))).toBe(before);
	});

	it("stay once anything else has happened in the group", () => {
		const world = new World(["a", "b"]);
		const { takeOut } = world.service.joinTogether(aWorkspaceId("w"), [
			anAgentId("a"),
			anAgentId("b"),
		]);
		world.service.send(aWorkspaceId("w"), "hello");
		expect(takeOut()).toBe(false);
		expect(world.service.state(aWorkspaceId("w")).members).toHaveLength(2);
	});

	it("say once that they can no longer be taken out: by whatever moved the group, or by that", () => {
		const world = new World(["a", "b", "c"]);
		const said: string[] = [];
		const first = world.service.joinTogether(aWorkspaceId("w"), [
			anAgentId("a"),
			anAgentId("b"),
		]);
		first.onceMoved(() => said.push("first"));
		expect(said).toEqual([]);
		const second = world.service.joinTogether(aWorkspaceId("w"), [
			anAgentId("c"),
		]);
		expect(said).toEqual(["first"]);
		second.onceMoved(() => said.push("second"));
		second.takeOut();
		expect(said).toEqual(["first", "second"]);
		// Asked after it moved on: at once.
		second.onceMoved(() => said.push("late"));
		expect(said).toEqual(["first", "second", "late"]);
	});

	it("say so when one of them ends, and not while the group is only read", () => {
		const world = new World(["a", "b"]);
		const moved = vi.fn();
		world.service
			.joinTogether(aWorkspaceId("w"), [anAgentId("a"), anAgentId("b")])
			.onceMoved(moved);
		world.service.observe();
		expect(moved).not.toHaveBeenCalled();
		world.gone("b");
		world.service.observe();
		expect(moved).toHaveBeenCalledOnce();
	});
});
