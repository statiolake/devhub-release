import { describe, expect, it } from "vitest";
import {
	EMPTY_TRANSCRIPT,
	entryId,
	type Transcript,
	type TranscriptEntry,
} from "../../model/conversation.js";
import { AgentInjectionQueue, IDLE_SETTLE_MS } from "../agent/injection.js";
import { SILENT_TURN_MS } from "../../model/memberState.js";
import { emptyGroup, groupStep, type GroupState } from "../../model/group.js";
import { GroupService, type GroupAgentNow } from "./groupService.js";
import { groupsInMemory } from "./groupStore.js";

const flush = () => new Promise((resolve) => setImmediate(resolve));

/**
 * The agents a group reads, their conversations, and the injection queue
 * between them, run round by round as `agentWiring` does: what is due goes
 * only to a settled prompt; written, it becomes the turn the test says.
 */
class World {
	readonly queue = new AgentInjectionQueue();
	readonly agents = new Map<string, GroupAgentNow>();
	readonly transcripts = new Map<string, TranscriptEntry[]>();
	readonly writes: {
		agentId: string;
		text: string;
		origin: string;
		interrupts: boolean;
	}[] = [];
	readonly failures: { summary: string; detail: string }[] = [];
	/** What each member answers to its next group message: words, a failure, or nothing yet. */
	readonly replies = new Map<string, string | "interrupted" | "hold">();
	readonly store = groupsInMemory();
	now = 1_000_000;
	#written = 0;
	service: GroupService;

	constructor(members: readonly string[] = []) {
		for (const id of members) this.add(id);
		this.service = this.start();
	}

	start(): GroupService {
		return new GroupService(
			{
				agents: () => [...this.agents.values()],
				workspaceName: (id) => (id === "w" ? "app" : undefined),
				transcript: async (agentId) => this.transcript(agentId),
				queue: (agentId, text, delivered) => {
					const id = `i${String(this.writes.length)}-${String(Math.random())}`;
					this.queue.queue(agentId, {
						id,
						text,
						origin: "group",
						state: "confirmed",
						delivered,
					});
					return id;
				},
				withdraw: (agentId, id) => {
					this.queue.cancel(agentId, id);
				},
				failed: (summary, detail) => {
					this.failures.push({ summary, detail });
				},
				changed: () => {},
				budget: () => 2,
				now: () => this.now,
				random: () => 0.5,
			},
			this.store,
		);
	}

	add(id: string, over: Partial<GroupAgentNow> = {}): void {
		this.agents.set(id, {
			id,
			name: id,
			workspaceId: "w",
			status: "idle",
			presentation: "gui",
			orchestrators: false,
			kind: "claude",
			contextKey: "s:0",
			...over,
		});
		this.transcripts.set(id, []);
	}

	set(id: string, over: Partial<GroupAgentNow>): void {
		this.agents.set(id, { ...this.agents.get(id)!, ...over });
	}

	transcript(agentId: string): Transcript {
		return {
			...EMPTY_TRANSCRIPT,
			state: { phase: "ready", turn: "none" },
			entries: this.transcripts.get(agentId) ?? [],
		};
	}

	/**
	 * One reconcile round: each agent's due words written into its
	 * conversation (and its turn run as `replies` says), then the group reads
	 * the agents.
	 */
	async round(): Promise<void> {
		for (const agent of this.agents.values()) {
			const due = this.queue.due(agent.id, agent.status as never, this.now);
			if (due === undefined) continue;
			this.#written += 1;
			this.writes.push({
				agentId: agent.id,
				text: due.text,
				origin: due.origin,
				interrupts: due.interrupts,
			});
			const entries = this.transcripts.get(agent.id)!;
			const n = String(entries.length);
			entries.push({
				kind: "user",
				id: entryId(`${agent.id}-u${n}`),
				parent: null,
				text: due.text,
				images: [],
				origin: due.origin,
				rewindable: true,
				send: `${agent.id}-s${n}`,
			});
			const reply = this.replies.get(agent.id);
			if (reply !== "hold") {
				entries.push(
					{
						kind: "assistant",
						id: entryId(`${agent.id}-a${n}`),
						parent: null,
						blocks: [
							{
								kind: "text",
								markdown:
									reply === "interrupted"
										? "half"
										: (reply ?? `${agent.id} says`),
							},
						],
						streaming: false,
					},
					{
						kind: "turn-end",
						id: entryId(`${agent.id}-e${n}`),
						outcome: reply === "interrupted" ? "interrupted" : "completed",
						detail: undefined,
						usage: undefined,
						durationMs: undefined,
						limit: undefined,
						answers: [],
					},
				);
			} else this.set(agent.id, { status: "working" });
			this.set(agent.id, { written: this.#written });
			this.queue.sent(agent.id, { kind: "written", written: this.#written });
		}
		this.service.observe();
		await flush();
	}

	/** Rounds until the floor is free (or `limit` rounds). */
	async settle(limit = 40): Promise<void> {
		for (let at = 0; at < limit; at += 1) {
			this.now += IDLE_SETTLE_MS;
			await this.round();
			if (this.service.state("w").floor === undefined) return;
		}
	}

	writesTo(agentId: string): string[] {
		return this.writes
			.filter((one) => one.agentId === agentId)
			.map((one) => one.text);
	}
}

describe("the group service", () => {
	it("(10) delivers through the injection queue with origin group, never interrupting, and waits while the member is at work or asking", async () => {
		const world = new World(["a", "b"]);
		world.service.join("w", "a");
		world.service.join("w", "b");
		world.set("a", { status: "working" });
		world.service.send("w", "@a hello");
		for (let at = 0; at < 5; at += 1) {
			world.now += IDLE_SETTLE_MS;
			await world.round();
		}
		expect(world.writes).toEqual([]);
		expect(world.service.wire("w").floor).toMatchObject({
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
			interrupts: false,
		});
		expect(world.service.state("w").log.at(-1)).toMatchObject({
			kind: "said",
			handle: "a",
			text: "a says",
		});
	});

	it("(11) is lazy: b's 発言 writes nothing to a, and reaches a whole in its next turn", async () => {
		const world = new World(["a", "b"]);
		world.service.join("w", "a");
		world.service.join("w", "b");
		world.replies.set("b", "b's long answer ".repeat(500));
		world.service.send("w", "@b only you");
		await world.settle();
		expect(world.writesTo("a")).toEqual([]);
		expect(world.writesTo("b")).toHaveLength(1);
		world.service.send("w", "@a now you");
		await world.settle();
		const [toA] = world.writesTo("a");
		expect(toA!.split("b's long answer ".repeat(500))).toHaveLength(2);
		expect(toA).toContain("only you");
	});

	it("(16) refuses a terminal and an agent of the orchestrator's as a member", () => {
		const world = new World(["a"]);
		world.add("t", { presentation: "tui" });
		world.add("m", { orchestrators: true });
		expect(() => world.service.join("w", "t")).toThrow(/ターミナル \(TUI\)/u);
		expect(() => world.service.join("w", "m")).toThrow(/Orchestrator/u);
		expect(
			world.service
				.wire("w")
				.others.map((one) => [one.agentId, one.refusal !== undefined]),
		).toEqual([
			["a", false],
			["t", true],
			["m", true],
		]);
	});

	it("refuses agent send between two members, and only between them", () => {
		const world = new World(["a", "b", "c"]);
		world.service.join("w", "a");
		world.service.join("w", "b");
		expect(world.service.sendRefusal("a", "b")).toMatch(/group ask/u);
		expect(world.service.sendRefusal("a", "c")).toBeUndefined();
		expect(world.service.sendRefusal("c", "a")).toBeUndefined();
		expect(world.service.sendRefusal(undefined, "a")).toBeUndefined();
	});

	it("logs and says a mention of no member, and sends nothing", async () => {
		const world = new World(["a"]);
		world.service.join("w", "a");
		world.service.send("w", "@zed hi");
		await world.settle(2);
		expect(world.writes).toEqual([]);
		expect(world.failures.at(-1)?.detail).toMatch(/@zed はメンバーではない/u);
		expect(world.service.state("w").log.at(-1)).toMatchObject({ kind: "note" });
	});

	it("(13) a member that ends mid-turn: logged, said, and the floor moves on", async () => {
		const world = new World(["a", "b"]);
		world.service.join("w", "a");
		world.service.join("w", "b");
		world.replies.set("a", "hold");
		world.service.send("w", "@a @b both");
		await world.settle(3);
		expect(world.service.state("w").floor?.agentId).toBe("a");
		world.agents.delete("a");
		await world.settle();
		expect(world.failures.map((one) => one.detail).join()).toMatch(
			/left during its turn/u,
		);
		expect(world.writesTo("b")).toHaveLength(1);
		expect(world.service.state("w").members.map((one) => one.handle)).toEqual([
			"b",
		]);
	});

	it("(9) an interrupted turn and one never taken fail: a note and a notice, its cursor kept, the floor on", async () => {
		const world = new World(["a", "b"]);
		world.service.join("w", "a");
		world.service.join("w", "b");
		world.replies.set("a", "interrupted");
		world.service.send("w", "@a @b q");
		await world.settle();
		expect(world.failures.at(0)?.detail).toBe("its turn ended interrupted");
		expect(
			world.service.state("w").members.find((one) => one.handle === "a")
				?.cursor,
		).toBe(1);
		expect(world.writesTo("b")).toHaveLength(1);
		// Silent: written, never taken for SILENT_TURN_MS.
		world.replies.set("a", "hold");
		world.service.send("w", "@a again");
		await world.settle(2);
		world.set("a", { status: "idle", silentSince: world.now });
		world.now += SILENT_TURN_MS;
		await world.round();
		expect(world.failures.at(-1)?.detail).toMatch(
			/has not taken the group's message/u,
		);
		expect(world.service.state("w").floor).toBeUndefined();
	});
});

describe("after a restart of DevHub (12)", () => {
	/** A group whose floor `a` holds at `stage`, kept as a store would keep it. */
	function kept(stage: "queued" | "written"): GroupState {
		let state = emptyGroup(2);
		const at = (input: Parameters<typeof groupStep>[1]) => {
			state = groupStep(state, input, 1).state;
		};
		at({ kind: "join", agentId: "a", handle: "a", cli: "claude" });
		at({ kind: "join", agentId: "b", handle: "b", cli: "claude" });
		at({ kind: "person", text: "q", order: ["a"], drawn: false });
		if (stage === "written")
			at({ kind: "written", agentId: "a", receipt: 7, context: "s:0" });
		return JSON.parse(JSON.stringify(state)) as GroupState;
	}

	function restarted(stage: "queued" | "written"): World {
		const world = new World(["a", "b"]);
		world.store.kept.set("w", kept(stage));
		world.service = world.start();
		return world;
	}

	/** The message the floor's turn had, as it would be in `a`'s journal. */
	function journal(world: World, ended: boolean): void {
		const text = "[グループ #1–#3] 前にあなたに届いてからの会話です (古い順)。";
		const entries = world.transcripts.get("a")!;
		entries.push({
			kind: "user",
			id: entryId("u"),
			parent: null,
			text,
			images: [],
			origin: "group",
			rewindable: true,
		});
		if (ended)
			entries.push(
				{
					kind: "assistant",
					id: entryId("x"),
					parent: null,
					blocks: [{ kind: "text", markdown: "done before" }],
					streaming: false,
				},
				{
					kind: "turn-end",
					id: entryId("e"),
					outcome: "completed",
					detail: undefined,
					usage: undefined,
					durationMs: undefined,
					limit: undefined,
					answers: [],
				},
			);
	}

	it("logs a turn that ended once", async () => {
		const world = restarted("written");
		journal(world, true);
		await world.round();
		await world.round();
		const said = world.service
			.state("w")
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
		expect(world.service.state("w").floor?.agentId).toBe("a");
		world.set("a", { status: "idle" });
		await world.round();
		expect(world.service.state("w").floor?.agentId).toBe("a");
		expect(world.writes).toEqual([]);
		expect(world.failures).toEqual([]);
	});

	it("sends once what never arrived", async () => {
		const world = restarted("queued");
		await world.settle();
		await world.settle();
		expect(world.writesTo("a")).toHaveLength(1);
		expect(world.service.state("w").log.at(-1)).toMatchObject({
			kind: "said",
			handle: "a",
		});
	});

	it("does not send again what it cannot tell arrived, and says so", async () => {
		const world = restarted("written");
		await world.settle();
		expect(world.writes).toEqual([]);
		expect(world.failures.at(-1)?.detail).toMatch(
			/cannot tell whether it arrived/u,
		);
		expect(world.service.state("w").floor).toBeUndefined();
	});
});
