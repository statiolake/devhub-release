import { taskSubject } from "../../model/subject.js";
import { entryId } from "../../model/conversation.js";
import { agentOfFork } from "../../model/forkWait.js";
import type { WordsOutcome } from "../agent/conversation/heldRecord.js";
import type { AgentId } from "../../model/ids.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { agentAs, type AgentSaid } from "../../model/agents.testKit.js";
import {
	taskId,
	escalationId,
	type TaskId,
	type EscalationId,
} from "../../model/orchestrationIds.js";
import { SILENT_TURN_MS } from "../../model/memberState.js";
import { FORK_CAP, SAVING_FORK_CAP } from "../../model/orchestratorModes.js";
import { WordsUnread } from "./leaderWords.js";
import { describe, expect, it } from "vitest";
import type { OrchestratorEvent } from "./events.js";
import {
	FAILED_HOLD_MS,
	WARMING_MS,
	FORK_TURN_WAIT_MS,
	ForkPool,
	SESSION_INIT_TRIES,
} from "./forks.js";
import { forkSubjects, handledWhileQueued } from "./forkDelivery.js";
import { forkActivity } from "./forkTurn.js";
import {
	pool,
	ORCH,
	delivery,
	answered,
	tick,
	needs,
	INIT,
} from "./forks.testKit.js";
import { agentSaid, aToolEntry } from "../../model/conversation.testKit.js";
import type { ToolEntry } from "../../model/conversation.js";

describe("a quit", () => {
	it("a fork whose start fails once the pool is gone is no failure: nothing reported, routed or held", async () => {
		const run = pool({ startHeld: true });
		expect(
			run.forks.offer(
				ORCH,
				delivery(answered(escalationId(1), taskId(1), "x")),
			),
		).toBe("fork");
		await tick();
		expect(run.heldStarts).toHaveLength(1);
		run.forks.dispose();
		run.heldStarts[0]!.reject(new Error("DevHub is quitting"));
		await tick();
		expect(run.forkFailures).toEqual([]);
		expect(run.routed).toEqual([]);
		expect(run.timers.filter((one) => one.live)).toEqual([]);
	});

	it("the control: before the quit the same failure is reported", async () => {
		const run = pool({ startHeld: true });
		run.forks.offer(ORCH, delivery(answered(escalationId(1), taskId(1), "x")));
		await tick();
		run.heldStarts[0]!.reject(new Error("DevHub is quitting"));
		await tick();
		expect(run.forkFailures).toEqual([]);
		run.heldStarts[1]!.reject(new Error("DevHub is quitting"));
		await tick();
		expect(run.forkFailures).toEqual([
			expect.stringContaining("DevHub is quitting"),
		]);
	});
});

describe("a fork stopped", () => {
	it("while it starts: what comes up is closed, and does nothing", async () => {
		const run = pool({ startHeld: true });
		run.forks.offer(ORCH, delivery(answered(escalationId(1), taskId(1), "x")));
		await tick();
		expect(run.forks.stop(run.forks.list()[0]!.key)).toBe(true);
		run.heldStarts[0]!.resolve(anAgentId("fork-late"));
		await tick();
		expect(run.closed).toEqual(["fork-late"]);
		expect(run.forks.list()).toEqual([]);
	});

	it("while its turn is read: it ended once, dropped, whatever the reading says", async () => {
		const run = pool();
		run.forks.offer(ORCH, delivery(answered(escalationId(1), taskId(1), "x")));
		await tick();
		const [fork] = run.forks.list();
		const { key } = fork!;
		const agentId = agentOfFork(fork!);
		const over = run.finish(agentId!, "done");
		expect(run.forks.stop(key)).toBe(true);
		await over;
		expect(run.overs).toHaveLength(1);
		expect(run.personDropped).toHaveLength(1);
		expect(run.closed).toEqual([agentId]);
		expect(run.forks.list()).toEqual([]);
	});
});

describe("the pool", () => {
	it("queues one delivery once: the same one offered again while it waits is that fork's", async () => {
		const run = pool();
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(12), taskId(7), "はい")),
		);
		await tick();
		// A fork is on !12: the next two wait behind it, and are the same.
		expect(
			run.forks.offer(
				ORCH,
				delivery(answered(escalationId(12), taskId(7), "続き")),
			),
		).toBe("fork");
		expect(
			run.forks.offer(
				ORCH,
				delivery(answered(escalationId(12), taskId(7), "続き")),
			),
		).toBe("fork");
		expect(
			run.forks.list().filter((one) => one.state === "queued"),
		).toHaveLength(1);
		// A different one is its own.
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(12), taskId(7), "別")),
		);
		expect(
			run.forks.list().filter((one) => one.state === "queued"),
		).toHaveLength(2);
	});

	it("forks each delivery, closes the row when its turn ends, and gives its summary to no one: not the router, not the next fork", async () => {
		const run = pool();
		expect(
			run.forks.offer(
				ORCH,
				delivery(answered(escalationId(12), taskId(7), "はい")),
			),
		).toBe("fork");
		await tick();
		expect(run.started.map((one) => one.label)).toEqual(["!12 の対応"]);
		expect(run.routed).toEqual([]);
		await run.finish("fork-1", "%7 の担当に承認を渡した");
		expect(run.closed).toEqual(["fork-1"]);
		// Its summary is the log's, never the router's.
		expect(run.routed).toEqual([]);
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(13), taskId(8), "いいえ")),
		);
		await tick();
		expect(run.started[1]!.text).not.toContain("%7 の担当に承認を渡した");
		expect(run.routed).toEqual([]);
	});

	it("closes a fork whose turn ended before it was ever seen working, once nothing is left to send it (F7)", async () => {
		const run = pool();
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(12), taskId(7), "はい")),
		);
		await tick();
		expect(run.started.map((one) => one.id)).toEqual(["fork-1"]);
		// Its first message still queued: not over, whatever its status.
		run.forks.observe([
			agentAs({ id: anAgentId("fork-1"), status: "idle", sending: true }),
		]);
		await tick();
		expect(run.closed).toEqual([]);
		// Taken, its turn already over in its conversation: closed, its slot freed.
		run.summaries.set("fork-1", "渡した");
		run.forks.observe([agentAs({ id: anAgentId("fork-1"), status: "idle" })]);
		await tick();
		expect(run.closed).toEqual(["fork-1"]);
		expect(run.routed).toEqual([]);
		expect(
			run.forks
				.list()
				.filter((one) => one.state === "working" || one.state === "starting"),
		).toEqual([]);
	});

	// The master: some 60 forks, a second apart, each closed with its
	// delivery as the last thing in its conversation and no answer —
	// 「(要約なし)」 to the router each time, the screening sent again.
	// Idle with nothing queued right after its message was typed is not
	// a turn over: its conversation says when it is.
	it("does not close a fork idle right after its message was typed, before its turn: only once its conversation ends a turn", async () => {
		const run = pool();
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(12), taskId(7), "はい")),
		);
		await tick();
		for (let look = 0; look < 10; look += 1) {
			run.clock.now += 3_000;
			run.forks.observe([agentAs({ id: anAgentId("fork-1"), status: "idle" })]);
			await tick();
		}
		expect(run.closed).toEqual([]);
		expect(run.forks.leaderTurnIds()).toEqual(["fork-1"]);
		// It runs its turn, then ends it: closed with what it said.
		run.forks.observe([
			agentAs({ id: anAgentId("fork-1"), status: "working" }),
		]);
		run.summaries.set("fork-1", "渡した");
		run.clock.now += 3_000;
		run.forks.observe([agentAs({ id: anAgentId("fork-1"), status: "idle" })]);
		await tick();
		expect(run.closed).toEqual(["fork-1"]);
		expect(run.routed).toEqual([]);
	});

	it("fails a fork that never runs its turn, loudly: held for the person, never closed as done with no summary", async () => {
		const run = pool();
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(12), taskId(7), "はい")),
		);
		await tick();
		const silent = async (id: string) => {
			run.forks.observe([agentAs({ id: anAgentId(id), status: "idle" })]);
			await tick();
			run.clock.now += FORK_TURN_WAIT_MS;
			run.forks.observe([agentAs({ id: anAgentId(id), status: "idle" })]);
			await tick();
		};
		// The first time another fork takes it, and the silent one is closed.
		await silent("fork-1");
		expect(run.forkFailures).toEqual([]);
		expect(run.closed).toEqual(["fork-1"]);
		await silent("fork-2");
		expect(run.forkFailures).toEqual([
			expect.stringContaining("no turn on its delivery ended"),
		]);
		expect(
			run.forks.list().find((one) => agentOfFork(one) === "fork-2"),
		).toMatchObject({ state: "failed" });
	});

	it("tells the router nothing of a screening fork: its verdict is on the escalation", async () => {
		const run = pool();
		const screening: OrchestratorEvent = {
			type: "devhub.screening",
			task: { id: taskId(7), title: "" },
			escalationId: escalationId(12),
			text: "メンバーが !12「x」(proceed, %7) を上げた",
			conditions: [],
		};
		run.forks.offer(ORCH, delivery(screening));
		await tick();
		await run.finish("fork-1", undefined);
		expect(run.closed).toEqual(["fork-1"]);
		expect(run.routed).toEqual([]);
	});

	it("a screening is its escalation's task's subject: one leader turn at a time about the task", async () => {
		const screening: OrchestratorEvent = {
			type: "devhub.screening",
			task: { id: taskId(7), title: "" },
			escalationId: escalationId(12),
			text: "メンバーが !12「x」(proceed, %7) を上げた",
			conditions: [],
		};
		expect(forkSubjects([screening])).toEqual([{ kind: "task", id: 7 }]);
		const run = pool();
		run.forks.offer(ORCH, delivery(needs(taskId(7))));
		run.forks.offer(ORCH, delivery(screening));
		await tick();
		expect(run.started).toHaveLength(1);
		await run.finish("fork-1", "付けた");
		await tick();
		expect(run.started).toHaveLength(2);
	});

	it("tells the router none of the summaries — however many gather, one that asks for it, or a turn of its own", async () => {
		const run = pool();
		for (let n = 1; n <= 9; n++) {
			run.forks.offer(
				ORCH,
				delivery(answered(escalationId(n), taskId(n), "はい")),
			);
			await tick();
			await run.finish(
				`fork-${String(n)}`,
				n === 9
					? "記録した\nリーダーへ: 以後の PR は draft で"
					: `done ${String(n)}`,
			);
		}
		// The person talks to it: still nothing piggybacks on its turn.
		run.forks.observe([agentAs({ id: ORCH, status: "working" })]);
		expect(run.routed).toEqual([]);
		// No quiet timer: nothing wakes the router on a clock.
		expect(run.timers.filter((one) => one.live)).toEqual([]);
	});

	it("runs at most saving's cap at once, and more when the cap rises", async () => {
		const cap = { now: SAVING_FORK_CAP };
		const run = pool({ cap: () => cap.now });
		for (let n = 1; n <= FORK_CAP + 1; n++)
			run.forks.offer(
				ORCH,
				delivery(answered(escalationId(n), taskId(n), "はい")),
			);
		await run.responded();
		expect(run.started).toHaveLength(SAVING_FORK_CAP);
		cap.now = FORK_CAP;
		run.forks.pump();
		await tick();
		expect(run.started).toHaveLength(FORK_CAP);
	});

	it("starts a pinned task's delivery past the cap, and counts it: the rest wait until the count is under", async () => {
		const run = pool({
			cap: () => 2,
			pinned: (events) =>
				events.some((one) => one.type === "task.notice" && one.task.id === 9),
		});
		run.forks.offer(ORCH, delivery(needs(taskId(1))));
		run.forks.offer(ORCH, delivery(needs(taskId(2))));
		run.forks.offer(ORCH, delivery(needs(taskId(3))));
		run.forks.offer(ORCH, delivery(needs(taskId(4))));
		await run.responded();
		expect(run.started.map((one) => one.label)).toEqual([
			"%1 [task.notice] の対応",
			"%2 [task.notice] の対応",
		]);
		// 2/2: the pinned task's line starts anyway, behind the waiting ones.
		run.forks.offer(ORCH, delivery(needs(taskId(9))));
		await run.responded();
		expect(run.started.map((one) => one.label).at(-1)).toBe(
			"%9 [task.notice] の対応",
		);
		expect(run.started).toHaveLength(3);
		// 3/2 → 2/2: still full, nothing else starts.
		await run.finish("fork-1", "ok");
		expect(run.started).toHaveLength(3);
		// 2/2 → 1/2: exactly one of the rest.
		await run.finish("fork-2", "ok");
		expect(run.started.map((one) => one.label).slice(3)).toEqual([
			"%3 [task.notice] の対応",
		]);
	});

	it("starts a pinned delivery past the cap ahead of an older ordinary one", async () => {
		const run = pool({
			cap: () => 1,
			pinned: (events) =>
				events.some((one) => one.type === "task.notice" && one.task.id === 9),
		});
		run.forks.offer(ORCH, delivery(needs(taskId(1))));
		await run.responded();
		run.forks.offer(ORCH, delivery(needs(taskId(2))));
		run.forks.offer(ORCH, delivery(needs(taskId(9))));
		await tick();
		expect(run.started.map((one) => one.label)).toEqual([
			"%1 [task.notice] の対応",
			"%9 [task.notice] の対応",
		]);
	});

	// The master: saving, "0/2 of 3" — handlers free, and nothing ran. A
	// pinned task's waiting delivery took a place in the cap even while
	// something else held it: two such filled saving's two, and every other
	// delivery — a worker's escalation to screen among them — waited on
	// places nobody could use.
	it("a pinned delivery held by anything but the cap holds no place: the rest get the free handlers, and the board says why each waits", async () => {
		const pinnedTask = (events: readonly OrchestratorEvent[]) =>
			events.some(
				(one) =>
					one.type === "task.notice" &&
					(one.task.id === 8 || one.task.id === 9),
			);
		let off = true;
		const run = pool({
			cap: () => SAVING_FORK_CAP,
			pinned: pinnedTask,
			heldBack: (events) =>
				off && pinnedTask(events) ? { kind: "mode_off" } : undefined,
		});
		run.forks.offer(ORCH, delivery(needs(taskId(9))));
		run.forks.offer(ORCH, delivery(needs(taskId(8))));
		run.forks.offer(ORCH, delivery(needs(taskId(1))));
		await run.responded();
		expect(run.started.map((one) => one.label)).toEqual([
			"%1 [task.notice] の対応",
		]);
		const queued = run.forks.list().filter((one) => one.state === "queued");
		expect(queued.map((one) => one.held)).toEqual([
			{ kind: "mode_off" },
			{ kind: "mode_off" },
		]);
		// The hold lifts: the pinned ones go, past the cap.
		off = false;
		run.forks.pump();
		await run.responded();
		expect(run.started).toHaveLength(3);
	});

	it("says why a delivery waits when every slot is taken", async () => {
		const run = pool({ cap: () => 1 });
		run.forks.offer(ORCH, delivery(needs(taskId(1))));
		run.forks.offer(ORCH, delivery(needs(taskId(2))));
		await tick();
		expect(
			run.forks.list().find((one) => one.state === "queued")?.held,
		).toEqual({ kind: "slots_taken", running: 1, cap: 1 });
	});

	it("keeps a pinned task's deliveries one at a time per subject", async () => {
		const run = pool({
			pinned: () => true,
		});
		run.forks.offer(ORCH, delivery(needs(taskId(9))));
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(9), taskId(9), "はい")),
		);
		await tick();
		expect(run.started).toHaveLength(1);
	});

	it("runs at most FORK_CAP at once and queues the rest", async () => {
		const run = pool();
		for (let n = 1; n <= FORK_CAP + 2; n++)
			run.forks.offer(
				ORCH,
				delivery(answered(escalationId(n), taskId(n), "はい")),
			);
		await run.responded();
		expect(run.started).toHaveLength(FORK_CAP);
		expect(
			run.forks.list().filter((one) => one.state === "queued"),
		).toHaveLength(2);
		await run.finish("fork-1", "ok");
		expect(run.started).toHaveLength(FORK_CAP + 1);
	});

	it("holds a delivery about a task a running fork is on; other tasks go in parallel", async () => {
		const run = pool();
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(1), taskId(7), "はい")),
		);
		run.forks.offer(ORCH, delivery(needs(taskId(7))));
		run.forks.offer(ORCH, delivery(needs(taskId(8))));
		await run.responded();
		expect(run.started.map((one) => one.label)).toEqual([
			"!1 の対応",
			"%8 [task.notice] の対応",
		]);
		await run.finish("fork-1", "ok");
		expect(run.started.map((one) => one.label).at(-1)).toBe(
			"%7 [task.notice] の対応",
		);
	});

	it("runs the queue first come, first served, but the person's words go ahead; still behind a fork on their task", async () => {
		const run = pool();
		// Each fork's first response in before the next: they run together.
		for (let n = 1; n <= FORK_CAP; n++) {
			run.forks.offer(ORCH, delivery(needs(taskId(n))));
			await run.responded();
		}
		run.forks.offer(ORCH, delivery(needs(taskId(10))));
		run.forks.offer(ORCH, delivery(needs(taskId(11))));
		// The person answers on task 20 (free) and task 1 (a fork is on it).
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(5), taskId(1), "はい")),
		);
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(6), taskId(20), "はい")),
		);
		await run.responded();
		expect(run.started).toHaveLength(FORK_CAP);
		// A slot frees on task 2: !5 is still behind task 1, !6 goes.
		await run.finish("fork-2", "ok");
		expect(run.started.map((one) => one.label).at(-1)).toBe("!6 の対応");
		await run.responded();
		await run.finish("fork-1", "ok");
		expect(run.started.map((one) => one.label).at(-1)).toBe("!5 の対応");
		await run.responded();
		// Then the rest, in the order they came.
		await run.finish("fork-3", "ok");
		expect(run.started.map((one) => one.label).at(-1)).toBe(
			"%10 [task.notice] の対応",
		);
	});

	it("drops a delivery that went stale while it waited, before its fork starts, and says so", async () => {
		const gone = new Set<number>();
		const run = pool({
			stale: (events) =>
				events.every(
					(one) => one.type === "task.notice" && gone.has(one.task.id),
				),
		});
		for (let n = 1; n <= FORK_CAP + 1; n++)
			run.forks.offer(ORCH, delivery(needs(taskId(n))));
		await run.responded();
		expect(run.started).toHaveLength(FORK_CAP);
		// Task 4 got an agent at work while it waited.
		gone.add(FORK_CAP + 1);
		await run.finish("fork-1", "ok");
		expect(run.started).toHaveLength(FORK_CAP);
		expect(run.dropped).toEqual([needs(taskId(FORK_CAP + 1))]);
		expect(run.forks.list().some((one) => one.state === "queued")).toBe(false);
		// Dropped stale, it was no turn: nothing of it is counted.
		expect(run.overs).toEqual([[needs(taskId(1))]]);
	});

	it("lets what waits about a task go with it, and nothing else: the person's words, another task's and the turn that runs stay", async () => {
		const run = pool();
		for (let n = 1; n <= FORK_CAP; n++) {
			run.forks.offer(ORCH, delivery(needs(taskId(n))));
			await run.responded();
		}
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(5), taskId(9), "B でいい")),
		);
		run.forks.offer(ORCH, delivery(needs(taskId(9))));
		run.forks.offer(ORCH, delivery(needs(taskId(10))));
		run.forks.taskLeft(taskId(9));
		run.forks.taskLeft(taskId(1));
		expect(
			run.forks
				.list()
				.filter((one) => one.state === "queued")
				.map((one) => one.label),
		).toEqual(["!5 の対応", "%10 [task.notice] の対応"]);
		expect(run.dropped).toEqual([needs(taskId(9))]);
		expect(run.started).toHaveLength(FORK_CAP);
		expect(run.overs).toEqual([]);
	});

	it("says a turn over, for its rows to be counted, when it ends — not when it starts, nor while it runs", async () => {
		const run = pool();
		run.forks.offer(ORCH, delivery(needs(taskId(1))));
		await run.responded();
		expect(run.started).toHaveLength(1);
		run.forks.observe([
			agentAs({ id: anAgentId("fork-1"), status: "working" }),
		]);
		await run.responded();
		expect(run.overs).toEqual([]);
		await run.finish("fork-1", "ok");
		expect(run.overs).toEqual([[needs(taskId(1))]]);
		// The person dropping one waiting: over too, it was theirs to drop.
		for (let n = 2; n <= FORK_CAP + 2; n++)
			run.forks.offer(ORCH, delivery(needs(taskId(n))));
		await run.responded();
		const waiting = run.forks.list().find((one) => one.state === "queued");
		expect(waiting).toBeDefined();
		run.forks.dropWaiting(waiting!.key);
		expect(run.overs.at(-1)).toEqual([needs(taskId(FORK_CAP + 2))]);
	});

	it("carries what waits, runs and is held until its turn is over: the person's answer is consumed there, never on the way", async () => {
		const run = pool();
		const isAnswer = (event: OrchestratorEvent) =>
			event.type === "person.answered" && event.escalationId === 5;
		// Each fork's first response in before the next: they run together.
		for (let n = 1; n <= FORK_CAP; n++) {
			run.forks.offer(ORCH, delivery(needs(taskId(n))));
			await run.responded();
		}
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(5), taskId(9), "B でいい")),
		);
		await run.responded();
		// Waiting for a slot: carried, not over.
		expect(run.forks.list().at(-1)?.state).toBe("queued");
		expect(run.forks.carrying(isAnswer)).toBe(true);
		await run.finish("fork-1", "ok");
		// Running: still carried.
		expect(run.started.at(-1)?.label).toBe("!5 の対応");
		expect(run.forks.carrying(isAnswer)).toBe(true);
		expect(run.overs).toEqual([[needs(taskId(1))]]);
		await run.finish(`fork-${String(FORK_CAP + 1)}`, "ok");
		// Over: told while still carried, then gone.
		expect(run.overs.at(-1)).toEqual([
			answered(escalationId(5), taskId(9), "B でいい"),
		]);
		expect(run.forks.carrying(isAnswer)).toBe(false);
	});

	it("lets what waits go with its orchestrator, said and told, nothing consumed: a clean restart keeps it", async () => {
		const run = pool();
		const { logs } = run;
		// Each fork's first response in before the next: they run together.
		for (let n = 1; n <= FORK_CAP; n++) {
			run.forks.offer(ORCH, delivery(needs(taskId(n))));
			await run.responded();
		}
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(5), taskId(9), "B でいい")),
		);
		await run.responded();
		// A clean restart's release keeps what waits for the next.
		run.forks.release({ keep: true });
		expect(
			run.forks.list().filter((one) => one.state === "queued"),
		).toHaveLength(1);
		expect(run.letGo).toEqual([]);
		run.forks.release();
		expect(run.forks.list().some((one) => one.state === "queued")).toBe(false);
		// Told (the dispatcher's log says it dropped), never consumed.
		expect(run.letGo).toEqual([
			answered(escalationId(5), taskId(9), "B でいい"),
		]);
		expect(run.overs).toEqual([]);
		expect(run.dropped).toEqual([]);
		expect(
			logs.some((line) =>
				line.includes(
					"let go with its orchestrator: what it carried stays due",
				),
			),
		).toBe(true);
	});

	it("drops a queued delivery another handler handled while it waited: a task it acted on, an escalation it settled", async () => {
		const handled = {
			tasks: new Map(),
			escalations: new Map(),
		};
		const run = pool({
			stale: (events, queuedAt) =>
				events.every((one) => handledWhileQueued(one, queuedAt, handled)),
		});
		// Each fork's first response in before the next: they run together.
		for (let n = 1; n <= FORK_CAP; n++) {
			run.forks.offer(ORCH, delivery(needs(taskId(n))));
			await run.responded();
		}
		// Waiting: task 9's start, and the person's answer to !5.
		run.forks.offer(ORCH, delivery(needs(taskId(9))));
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(5), taskId(8), "B でいい")),
		);
		await run.responded();
		expect(run.started).toHaveLength(FORK_CAP);
		// fork-1's handler, on task 1, also nudged task 9's agent and
		// withdrew !5, which its answer settled.
		const later = Date.now() + 1000;
		handled.tasks.set(9, later);
		handled.escalations.set(5, later);
		await run.finish("fork-1", "ok");
		await run.finish("fork-2", "ok");
		await tick();
		expect(run.dropped).toEqual([
			answered(escalationId(5), taskId(8), "B でいい"),
			needs(taskId(9)),
		]);
		expect(run.forks.list().some((one) => one.state === "queued")).toBe(false);
	});

	it("keeps what a handler acted on only before it was queued, and what no handler touched", () => {
		const at = 1_000;
		const read = {
			tasks: new Map([[taskId(9), at - 1]]),
			escalations: new Map([[escalationId(5), at + 1]]),
		};
		expect(handledWhileQueued(needs(taskId(9)), at, read)).toBe(false);
		expect(handledWhileQueued(needs(taskId(3)), at, read)).toBe(false);
		expect(
			handledWhileQueued(answered(escalationId(5), taskId(8), "x"), at, read),
		).toBe(true);
		expect(
			handledWhileQueued(answered(escalationId(6), taskId(8), "x"), at, read),
		).toBe(false);
		expect(
			handledWhileQueued(
				{
					type: "person.new_request",
					task: { id: taskId(8), title: "" },
					text: "x",
				},
				at,
				read,
			),
		).toBe(false);
	});

	it("forks while the router is in a turn of its own", async () => {
		const run = pool();
		run.forks.observe([agentAs({ id: ORCH, status: "working" })]);
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(1), taskId(7), "はい")),
		);
		await tick();
		expect(run.started).toHaveLength(1);
	});

	it("closes a router turn whose words were never taken in SILENT_TURN_MS, whatever the router's status: once, as router_turn_unseen", async () => {
		const run = pool({
			enabled: false,
			routerSend: () => new Promise(() => undefined),
		});
		expect(run.forks.offer(ORCH, delivery(needs(taskId(1))))).toBe("router");
		for (let look = 0; look < 200; look += 1) {
			run.clock.now += 60_000;
			run.forks.observe([agentAs({ id: ORCH, status: "error" })]);
			await tick();
		}
		expect(run.failed).toEqual(["router_turn_unseen"]);
		// Told as failed: its rows said, what the person gave still due.
		expect(run.overs).toEqual([]);
		expect(run.failedOvers).toEqual([[needs(taskId(1))]]);
		expect(run.forks.list()).toEqual([]);
	});

	it("watches the router only while the network is there: away, its silence is no failure; back, counted from then", async () => {
		const network = { away: true, backAt: undefined as number | undefined };
		const run = pool({
			enabled: false,
			routerSend: () => new Promise(() => undefined),
			network,
		});
		expect(run.forks.offer(ORCH, delivery(needs(taskId(1))))).toBe("router");
		const look = async (minutes: number) => {
			for (let one = 0; one < minutes; one += 1) {
				run.clock.now += 60_000;
				run.forks.observe([agentAs({ id: ORCH, status: "idle" })]);
				await tick();
			}
		};
		// Away: far past SILENT_TURN_MS, nothing said, the turn still open.
		await look(60);
		expect(run.failed).toEqual([]);
		expect(run.forks.list()).toHaveLength(1);
		// Back: the silence counts from now, not from the words.
		network.away = false;
		network.backAt = run.clock.now;
		await look(SILENT_TURN_MS / 60_000 - 1);
		expect(run.failed).toEqual([]);
		await look(2);
		expect(run.failed).toEqual(["router_turn_unseen"]);
	});

	it("ends a router turn with its router gone: counted once it took the words, else not — said again, as after a restart", async () => {
		const untaken = pool({
			enabled: false,
			routerSend: () => new Promise(() => undefined),
		});
		expect(untaken.forks.offer(ORCH, delivery(needs(taskId(1))))).toBe(
			"router",
		);
		untaken.forks.observe([agentAs({ id: ORCH, status: "idle" })]);
		await tick();
		untaken.forks.observe([]);
		await tick();
		expect(untaken.forks.list()).toEqual([]);
		expect(untaken.overs).toEqual([]);
		expect(untaken.failed).toEqual([]);
		expect(
			untaken.forks.carries({
				subject: taskSubject(taskId(1)),
				kind: "start_member",
				marks: null,
			}),
		).toBe(false);

		const taken = pool({ enabled: false });
		expect(taken.forks.offer(ORCH, delivery(needs(taskId(1))))).toBe("router");
		taken.forks.observe([agentAs({ id: ORCH, status: "working" })]);
		await tick();
		taken.forks.observe([]);
		await tick();
		expect(taken.forks.list()).toEqual([]);
		expect(taken.overs).toEqual([[needs(taskId(1))]]);
		expect(taken.failed).toEqual([]);
	});

	it("falls back to the router: setting off, a problem, init, a failed start, a fork gone", async () => {
		const off = pool({ enabled: false });
		expect(
			off.forks.offer(
				ORCH,
				delivery(answered(escalationId(1), taskId(1), "x")),
			),
		).toBe("router");
		const codex = pool({ problem: "a codex orchestrator has no session" });
		expect(
			codex.forks.offer(
				ORCH,
				delivery(answered(escalationId(1), taskId(1), "x")),
			),
		).toBe("router");
		const init = pool();
		expect(init.forks.offer(ORCH, delivery({ type: "devhub.init" }))).toBe(
			"router",
		);

		const failing = pool({ startFails: true });
		const one = delivery(answered(escalationId(1), taskId(1), "x"));
		expect(failing.forks.offer(ORCH, one)).toBe("fork");
		await tick();
		expect(failing.routed).toEqual(one.texts);
		// A delivery the router takes itself is DevHub's events, not a report.
		expect(failing.routedOrigins).toEqual(one.texts.map(() => undefined));

		const gone = pool();
		const two = delivery(answered(escalationId(2), taskId(2), "y"));
		gone.forks.offer(ORCH, two);
		await tick();
		gone.forks.observe([
			agentAs({ id: anAgentId("fork-1"), status: "working" }),
		]);
		gone.forks.observe([]);
		await tick();
		// Another fork takes it: neither held nor routed.
		expect(gone.started).toHaveLength(2);
		expect(gone.routed).toEqual([]);
		expect(gone.forkFailures).toEqual([]);
		gone.forks.observe([
			agentAs({ id: anAgentId("fork-2"), status: "working" }),
		]);
		gone.forks.observe([]);
		await tick();
		// That one gone too: held for the person, shown failed with why …
		expect(gone.routed).toEqual([]);
		expect(gone.forks.list()).toMatchObject([
			{
				key: "fork-1",
				state: "failed",
				failure: {
					message: "its agent went before it summarised",
					shown: expect.stringMatching(/エージェント/u) as string,
				},
			},
		]);
		// … and goes to the router after the hold.
		const hold = gone.timers.find(
			(one) => one.live && one.ms === FAILED_HOLD_MS,
		)!;
		hold.run();
		expect(gone.routed).toEqual(two.texts);
		// Routed: the router carries it now, on its own pane.
		expect(gone.forks.list()).toMatchObject([
			{ key: "fork-1", agentId: ORCH, state: "working" },
		]);
		expect(gone.forks.routeFailed("fork-1")).toBe(false);
	});

	it("takes more for an answer's handler: while it waits, starts, runs; not once it has ended", async () => {
		const waiting = pool({ cap: () => 0 });
		waiting.forks.offer(
			ORCH,
			delivery(answered(escalationId(3), taskId(3), "z")),
		);
		expect(waiting.forks.followUp(escalationId(3), "more")).toBe(true);
		expect(waiting.forks.deliveries().waiting).toHaveLength(1);
		expect(waiting.forks.followUp(escalationId(4), "more")).toBe(false);

		const run = pool();
		run.forks.offer(ORCH, delivery(answered(escalationId(3), taskId(3), "z")));
		// Starting: sent once it has.
		expect(run.forks.followUp(escalationId(3), "early")).toBe(true);
		expect(run.routed).toEqual([]);
		await tick();
		expect(run.routed).toEqual(["early"]);
		expect(run.forks.followUp(escalationId(3), "late")).toBe(true);
		expect(run.routed).toEqual(["early", "late"]);
		await run.finish("fork-1", "done");
		expect(run.forks.followUp(escalationId(3), "after")).toBe(false);
	});

	it("fails a fork whose program ended before its turn did, at once, and closes one that sleeps after it", async () => {
		const run = pool();
		run.forks.offer(ORCH, delivery(answered(escalationId(3), taskId(3), "z")));
		await tick();
		for (const id of ["fork-1", "fork-2"]) {
			run.forks.observe([agentAs({ id: anAgentId(id), status: "working" })]);
			run.forks.observe([
				agentAs({
					id: anAgentId(id),
					status: "idle",
					asleep: true,
					lastTurn: { outcome: "interrupted" },
				}),
			]);
			await tick();
		}
		expect(run.forks.list()[0]).toMatchObject({
			state: "failed",
			failure: { message: "its agent's program ended before it summarised" },
		});

		const slept = pool();
		slept.forks.offer(
			ORCH,
			delivery(answered(escalationId(3), taskId(3), "z")),
		);
		await tick();
		slept.forks.observe([
			agentAs({
				id: anAgentId("fork-1"),
				status: "idle",
				asleep: true,
				lastTurn: { outcome: "completed" },
			}),
		]);
		await tick();
		expect(slept.forks.list()[0]?.state).not.toBe("failed");
	});

	it("sends a failed fork's delivery to the router when the person asks, once", async () => {
		const run = pool();
		const one = delivery(answered(escalationId(3), taskId(3), "z"));
		run.forks.offer(ORCH, one);
		await tick();
		for (const id of ["fork-1", "fork-2"]) {
			run.forks.observe([agentAs({ id: anAgentId(id), status: "working" })]);
			run.forks.observe([agentAs({ id: anAgentId(id), status: "error" })]);
			await tick();
		}
		expect(run.forks.list()[0]).toMatchObject({
			state: "failed",
			agentId: "fork-2",
			failure: { message: "its agent failed" },
		});
		expect(run.forks.routeFailed("fork-1")).toBe(true);
		expect(run.routed).toEqual(one.texts);
		expect(run.forks.routeFailed("fork-1")).toBe(false);
		// The hold is cancelled: nothing goes twice.
		for (const timer of run.timers) if (timer.live) timer.run();
		expect(run.routed).toEqual(one.texts);
	});
});

describe("a failed fork's delivery, held when its orchestrator changes", () => {
	async function held(router?: () => AgentId) {
		const run = pool(router === undefined ? {} : { router });
		const one = delivery(answered(escalationId(3), taskId(3), "z"));
		run.forks.offer(ORCH, one);
		await tick();
		for (const id of ["fork-1", "fork-2"]) {
			run.forks.observe([agentAs({ id: anAgentId(id), status: "working" })]);
			run.forks.observe([agentAs({ id: anAgentId(id), status: "error" })]);
			await tick();
		}
		expect(run.forks.list()[0]).toMatchObject({ state: "failed" });
		return { run, one };
	}

	it("is let go with the orchestrator, as what waits is: never typed to one that went", async () => {
		const { run, one } = await held();
		run.forks.release();
		expect(run.letGo).toEqual(one.events);
		for (const timer of run.timers) if (timer.live) timer.run();
		expect(run.routed).toEqual([]);
		expect(run.forks.routeFailed("fork-1")).toBe(false);
	});

	it("goes to the restarted orchestrator after a clean restart", async () => {
		const next = anAgentId("orchestrator-next");
		let router = ORCH;
		const { run, one } = await held(() => router);
		run.forks.release({ keep: true });
		router = next;
		run.forks.retarget(next);
		expect(run.forks.routeFailed("fork-1")).toBe(true);
		expect(run.routed).toEqual(one.texts);
		expect(run.routedTo).toEqual([next]);
	});
});

describe("what the screen shows", () => {
	it("lists every fork in delivery order, with its state, times, activity and summary", async () => {
		let now = 1_000;
		const activities = new Map<string, string>([
			["fork-1", "Bash: devhub --tell status %7"],
		]);
		const started: AgentId[] = [];
		const forks = new ForkPool({
			network: { away: false, backAt: undefined },
			enabled: () => true,
			problem: () => undefined,
			start: () => {
				started.push(anAgentId(`fork-${String(started.length + 1)}`));
				return Promise.resolve(started.at(-1)!);
			},
			finished: () => Promise.resolve({ over: true, text: "渡した" }),
			activity: (id) => Promise.resolve(activities.get(id)),
			close: () => undefined,
			deliver: () => ({ kind: "written", written: 0 }),
			now: () => now,
		});
		for (let n = 1; n <= FORK_CAP + 1; n++)
			forks.offer(ORCH, delivery(answered(escalationId(n), taskId(n), "はい")));
		await tick();
		now = 4_000;
		forks.observe(started.map((id) => agentAs({ id, status: "working" })));
		await tick();
		const listed = forks.list();
		const [first, last] = [listed[0], listed.at(-1)];
		expect(first).toMatchObject({
			key: "fork-1",
			agentId: "fork-1",
			label: "!1 の対応",
			state: "working",
			tasks: [1],
			queuedAt: 1_000,
			startedAt: 1_000,
			activity: "Bash: devhub --tell status %7",
		});
		expect(last).toMatchObject({
			key: `fork-${String(FORK_CAP + 1)}`,
			state: "queued",
		});
		now = 9_000;
		forks.observe(
			started.map((id) =>
				agentAs({ id, status: id === "fork-1" ? "idle" : "working" }),
			),
		);
		await tick();
		// Done: off the list at once, as a background task leaves its list.
		// The one that waited for a slot starts in the freed one, in its place.
		expect(forks.list().map((one) => one.key)).toEqual(
			Array.from({ length: FORK_CAP }, (_, at) => `fork-${String(at + 2)}`),
		);
	});

	it("says what a fork is doing off its transcript: its running call, else its last line", async () => {
		const tool = (status: ToolEntry["status"]) =>
			aToolEntry({
				id: entryId("t"),
				title: { verb: "Bash", target: "devhub --tell board" },
				status,
			});
		expect(forkActivity([agentSaid("見ます"), tool("running")])).toBe(
			"Bash: devhub --tell board",
		);
		expect(
			forkActivity([tool("succeeded"), agentSaid("確かめた\n\n%7 に渡す")]),
		).toBe("%7 に渡す");
		expect(forkActivity([agentSaid("x".repeat(200))])!.length).toBe(80);
		expect(forkActivity([])).toBeUndefined();
	});
});

describe("forks of one conversation started together", () => {
	/** The agents as the forks started so far stand, each `status`, the first's cache as `first` says. */
	const agents = (run: ReturnType<typeof pool>, first: Partial<AgentSaid>) =>
		run.started.map((one, index) =>
			agentAs({
				status: "working",
				...(index === 0 ? first : {}),
				id: one.id,
			}),
		);

	it("start one first, and the rest once its first response wrote the prompt cache", async () => {
		const run = pool();
		for (let n = 1; n <= FORK_CAP; n++)
			run.forks.offer(ORCH, delivery(needs(taskId(n))));
		await tick();
		expect(run.started.map((one) => one.label)).toEqual([
			"%1 [task.notice] の対応",
		]);
		expect(
			run.forks
				.list()
				.filter((one) => one.state === "queued")
				.map((one) => one.held),
		).toEqual(
			Array.from({ length: FORK_CAP - 1 }, () => ({ kind: "prompt_cache" })),
		);
		// At work, and its copy of the router's past read: a cache written
		// before it started is the router's, not its own response.
		run.forks.observe(agents(run, { cacheWrittenAt: run.clock.now - 60_000 }));
		run.forks.observe(agents(run, {}));
		await tick();
		expect(run.started).toHaveLength(1);
		// Its first response: the rest start, together.
		run.clock.now += 5_000;
		run.forks.observe(agents(run, { cacheWrittenAt: run.clock.now }));
		await tick();
		expect(run.started.map((one) => one.label)).toEqual(
			Array.from(
				{ length: FORK_CAP },
				(_, at) => `%${String(at + 1)} [task.notice] の対応`,
			),
		);
		expect(run.forkFailures).toEqual([]);
	});

	it("start the rest when the first says nothing for WARMING_MS", async () => {
		const run = pool();
		for (let n = 1; n <= 3; n++)
			run.forks.offer(ORCH, delivery(needs(taskId(n))));
		await tick();
		run.clock.now += WARMING_MS - 1;
		run.forks.observe(agents(run, {}));
		await tick();
		expect(run.started).toHaveLength(1);
		run.clock.now += 1;
		run.forks.observe(agents(run, {}));
		await tick();
		expect(run.started).toHaveLength(2);
	});

	it("start the next when the first fails before its first response: its own delivery, again", async () => {
		const run = pool();
		for (let n = 1; n <= FORK_CAP; n++)
			run.forks.offer(ORCH, delivery(needs(taskId(n))));
		await tick();
		expect(run.started).toHaveLength(1);
		run.forks.observe(agents(run, { status: "error" }));
		await tick();
		expect(run.forkFailures).toEqual([]);
		expect(run.closed).toEqual(["fork-1"]);
		expect(run.started.map((one) => one.label).slice(1)).toEqual([
			"%1 [task.notice] の対応",
		]);
	});

	it("start the rest when the first could not start twice: the router has its delivery at once", async () => {
		const run = pool({ startHeld: true });
		for (let n = 1; n <= 2; n++)
			run.forks.offer(ORCH, delivery(needs(taskId(n))));
		await tick();
		expect(run.heldStarts).toHaveLength(1);
		run.heldStarts[0]!.reject(new Error("the launch failed"));
		await tick();
		expect(run.routed).toEqual([]);
		run.heldStarts[1]!.reject(new Error("the launch failed"));
		await tick();
		expect(run.forkFailures).toEqual(["it could not start: the launch failed"]);
		expect(run.routed).toHaveLength(1);
		expect(run.heldStarts).toHaveLength(3);
	});

	it("hold nothing of a fresh session's: a gate check reads no cache of the router's", async () => {
		const run = pool({
			purposeFor: (events) =>
				events.some((one) => one.type === "task.notice" && one.task.id === 2)
					? "gate_checker"
					: undefined,
		});
		run.forks.offer(ORCH, delivery(needs(taskId(1))));
		run.forks.offer(ORCH, delivery(needs(taskId(2))));
		run.forks.offer(ORCH, delivery(needs(taskId(3))));
		await tick();
		expect(run.started).toHaveLength(2);
		expect(
			run.forks.list().filter((one) => one.state === "queued"),
		).toHaveLength(1);
	});
});

describe("a router with no session to fork", () => {
	it("holds what comes, asks for init once, and starts the forks once the router's init turn ended", async () => {
		const run = pool({ sessionless: true });
		run.forks.offer(ORCH, delivery(needs(taskId(1))));
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(3), taskId(2), "はい")),
		);
		run.forks.offer(ORCH, delivery(needs(taskId(4))));
		await run.responded();
		// Nothing failed: init was asked, once, and the router is at it (a
		// turn of the pool, ahead of what waits).
		expect(run.inits).toEqual([ORCH]);
		expect(run.routed).toEqual(["init"]);
		expect(run.started).toEqual([]);
		expect(run.forks.list().map((one) => one.state)).toEqual([
			"queued",
			"queued",
			"queued",
			"working",
		]);
		// The person's words are marked (they go first, as ever).
		expect(run.forks.list().filter((one) => one.person === true)).toHaveLength(
			1,
		);
		// The router takes its init: a turn, then idle with a session.
		run.forks.observe([agentAs({ id: ORCH, status: "working" })]);
		await tick();
		expect(run.started).toEqual([]);
		run.state.session = true;
		run.forks.observe([agentAs({ id: ORCH, status: "idle" })]);
		await tick();
		// One first; the rest once its first response wrote the cache.
		expect(run.started.map((one) => one.label)).toHaveLength(1);
		await run.responded();
		expect(run.started.map((one) => one.label)).toHaveLength(3);
		expect(run.inits).toEqual([ORCH]);
	});

	it("asks for init again when the session is lost, and routes to the router only after SESSION_INIT_TRIES that made none", async () => {
		const run = pool({ sessionless: true });
		run.forks.offer(ORCH, delivery(needs(taskId(1))));
		await tick();
		for (let attempt = 1; attempt < SESSION_INIT_TRIES; attempt += 1) {
			run.forks.observe([agentAs({ id: ORCH, status: "working" })]);
			run.forks.observe([agentAs({ id: ORCH, status: "idle" })]);
			await tick();
		}
		expect(run.inits).toHaveLength(SESSION_INIT_TRIES);
		expect(run.routed).toEqual(Array(SESSION_INIT_TRIES).fill("init"));
		run.forks.observe([agentAs({ id: ORCH, status: "working" })]);
		run.forks.observe([agentAs({ id: ORCH, status: "idle" })]);
		await tick();
		// No session after every init: it goes to the router, as before forks.
		expect(run.routed).toHaveLength(SESSION_INIT_TRIES + 1);
		expect(run.forks.list()).toMatchObject([
			{ key: "fork-1", agentId: ORCH, state: "working" },
		]);
	});

	it("asks for no second init while the router's start init is on its way: what waits goes once that turn ends (F2)", async () => {
		const run = pool({ sessionless: true });
		run.forks.offer(ORCH, INIT);
		run.forks.offer(ORCH, delivery(needs(taskId(1))));
		await tick();
		// Held for the init turn: never tried, so never refused.
		expect(run.inits).toEqual([]);
		expect(run.started).toEqual([]);
		// Its init queued, then its turn over, too short to be seen working.
		run.forks.observe([agentAs({ id: ORCH, status: "idle", sending: true })]);
		run.state.session = true;
		run.forks.observe([agentAs({ id: ORCH, status: "idle" })]);
		await tick();
		expect(run.started.map((one) => one.label)).toHaveLength(1);
		expect(run.inits).toEqual([]);
		expect(run.routed).toEqual(["init"]);
	});

	it("keeps one init for a router: a second while one runs is not queued, a newer one waiting takes the older's place", async () => {
		const run = pool({ sessionless: true });
		run.forks.offer(ORCH, INIT);
		run.forks.offer(ORCH, INIT);
		await tick();
		expect(run.routed).toEqual(["init"]);
		expect(run.dropped).toEqual(INIT.events);
		expect(run.forks.list()).toMatchObject([
			{ agentId: ORCH, state: "working" },
		]);
	});

	it("holds the router's init until its words are taken: a router read idle before then has not ended it, and no second init is asked", async () => {
		let take: ((taken: WordsOutcome) => void) | undefined;
		const run = pool({
			sessionless: true,
			routerSend: () =>
				new Promise((resolve) => {
					take = resolve;
				}),
		});
		run.forks.offer(ORCH, delivery(needs(taskId(1))));
		await tick();
		expect(run.inits).toEqual([ORCH]);
		// Idle before its CLI took the init: the turn is not over.
		run.forks.observe([agentAs({ id: ORCH, status: "idle" })]);
		await tick();
		expect(run.inits).toEqual([ORCH]);
		expect(run.started).toEqual([]);
		// Taken and read back: over, the session made, the fork goes.
		run.state.session = true;
		take!({ kind: "written", written: 1 });
		await tick();
		run.forks.observe([agentAs({ id: ORCH, status: "idle", written: 1 })]);
		await tick();
		expect(run.started).toHaveLength(1);
		expect(run.inits).toEqual([ORCH]);
	});

	it("what waited for a router that went is the next router's: started once its init turn ends, never held for the gone one (F23)", async () => {
		const NEXT = anAgentId("orch-next");
		const run = pool({ sessionless: true });
		run.forks.offer(ORCH, delivery(needs(taskId(1))));
		await tick();
		expect(run.inits).toEqual([ORCH]);
		// The router ends without a release; another is started, its init
		// first.
		run.forks.offer(NEXT, INIT);
		run.forks.retarget(NEXT);
		await tick();
		expect(run.inits).toEqual([ORCH]);
		run.forks.observe([agentAs({ id: NEXT, status: "working" })]);
		run.state.session = true;
		run.forks.observe([agentAs({ id: NEXT, status: "idle" })]);
		await tick();
		expect(run.started.map((one) => one.label)).toHaveLength(1);
		expect(run.forks.list().filter((one) => one.state === "queued")).toEqual(
			[],
		);
	});

	it("lets the person drop a waiting delivery — their own words only when they say so — logged as theirs", async () => {
		const run = pool({ sessionless: true });
		run.forks.offer(ORCH, delivery(needs(taskId(1))));
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(3), taskId(2), "はい")),
		);
		await tick();
		const words = run.forks.list().find((one) => one.person === true);
		const line = run.forks.list().find((one) => one.person !== true);
		expect(run.forks.dropWaiting(words!.key)).toBe("person");
		expect(run.forks.dropAllWaiting()).toEqual([line!.key]);
		expect(run.personDropped).toEqual([needs(taskId(1))]);
		expect(run.forks.dropWaiting(words!.key, { words: true })).toBe("dropped");
		// Nothing waits: the router's init turn runs on.
		expect(run.forks.list()).toMatchObject([
			{ label: "[devhub.init] の対応", state: "working" },
		]);
		expect(run.forks.dropWaiting("fork-99")).toBe("unknown");
	});
});

describe("a handler waiting on its background work", () => {
	it("is ended by DevHub as if its turn ended, and its slot freed", async () => {
		const run = pool({ cap: () => 1 });
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(1), taskId(1), "はい")),
		);
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(2), taskId(2), "はい")),
		);
		await tick();
		expect(run.started).toHaveLength(1);
		run.forks.observe([
			agentAs({ id: anAgentId("fork-1"), status: "background" }),
		]);
		expect(run.forks.leaderTurnIds()).toEqual(["fork-1"]);
		expect(run.forks.endStalled(anAgentId("fork-1"))).toBe(true);
		await tick();
		expect(run.closed).toEqual(["fork-1"]);
		expect(run.forks.leaderTurnIds()).toEqual(["fork-2"]);
		expect(run.started).toHaveLength(2);
		expect(run.forks.endStalled(anAgentId("fork-1"))).toBe(false);
	});
});

describe("a restart of the orchestrator", () => {
	it("puts each handler at work back in the queue, exactly once: no failure, no ladder, nothing to the router", async () => {
		const run = pool();
		expect(run.forks.offer(ORCH, delivery(needs(taskId(7))))).toBe("fork");
		await tick();
		expect(run.started.map((one) => one.id)).toEqual(["fork-1"]);
		expect(run.forks.requeueRunning()).toBe(1);
		expect(run.closed).toEqual(["fork-1"]);
		expect(run.forks.list().map((one) => one.state)).toEqual(["queued"]);
		// Nothing more to put back: once only.
		expect(run.forks.requeueRunning()).toBe(0);
		run.forks.pump();
		await tick();
		expect(run.started.map((one) => one.id)).toEqual(["fork-1", "fork-2"]);
		expect(run.started[1]!.label).toBe(run.started[0]!.label);
		// The closed fork going is no failure.
		run.forks.observe([
			agentAs({ id: anAgentId("fork-2"), status: "working" }),
		]);
		expect(run.forks.list().map((one) => one.state)).toEqual(["working"]);
		expect(run.routed).toEqual([]);
		expect(run.overs).toEqual([]);
		expect(run.failedOvers).toEqual([]);
	});

	it("closes a handler put back while it was still starting, and starts it once again", async () => {
		const run = pool();
		run.forks.offer(ORCH, delivery(needs(taskId(3))));
		// Before its start resolved.
		expect(run.forks.requeueRunning()).toBe(1);
		await tick();
		expect(run.closed).toEqual(["fork-1"]);
		run.forks.pump();
		await tick();
		expect(run.started).toHaveLength(2);
		expect(run.forks.list().map((one) => one.state)).toEqual(["working"]);
	});
});

describe("the person's pictures in a delivery (docs/orchestrator.md, 「Pictures with the person's words」)", () => {
	const withPictures = (
		id: EscalationId,
		task: TaskId,
		pictures: readonly string[],
	): OrchestratorEvent => ({
		type: "person.answered",
		task: { id: task, title: "" },
		escalationId: id,
		title: "q",
		agents: [],
		answers: [{ text: "これを見て", pictures }],
	});

	it("go with the fork's first message as its image blocks", async () => {
		const run = pool();
		run.forks.offer(
			ORCH,
			delivery(withPictures(escalationId(3), taskId(1), ["/k/answer-1.png"])),
		);
		await run.responded();
		expect(run.started).toHaveLength(1);
		expect(run.started[0]!.pictures).toEqual(["/k/answer-1.png"]);
		// A delivery that carries none starts with none.
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(4), taskId(2), "はい")),
		);
		await tick();
		expect(run.started[1]!.pictures).toEqual([]);
	});

	it("go to the router with the delivery when the fork could not start", async () => {
		const run = pool({ startFails: true });
		const one = delivery(
			withPictures(escalationId(5), taskId(1), ["/k/a.png", "/k/b.png"]),
		);
		run.forks.offer(ORCH, one);
		await tick();
		expect(run.routed).toEqual(one.texts);
		expect(run.routedPictures).toEqual([["/k/a.png", "/k/b.png"]]);
	});
});

// The master reads the board, not a fork's
// last words — a remark or a question it ends with was read by no one.
describe("a fork's last words, read for the master", () => {
	const NOTE_HEAD =
		"システム: この番の最後の次の言葉には、マスターの答えか行動を待つもの";

	it("tells a fork whose words are for the master once, keeps it open for its reply, then closes it with both", async () => {
		const read: string[] = [];
		const run = pool({
			readWords: (text) => {
				read.push(text);
				return Promise.resolve("master");
			},
		});
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(12), taskId(7), "はい")),
		);
		await tick();
		run.asked.set("fork-1", entryId("m1"));
		await run.finish(
			"fork-1",
			"!12 を代理回答した。マスター、%7 の方針はこれでよいですか？",
		);
		expect(read).toEqual([
			"!12 を代理回答した。マスター、%7 の方針はこれでよいですか？",
		]);
		expect(run.closed).toEqual([]);
		expect(run.overs).toEqual([]);
		expect(run.routed).toHaveLength(1);
		expect(run.routed[0]).toContain(NOTE_HEAD);
		expect(run.routed[0]).toContain(
			"> !12 を代理回答した。マスター、%7 の方針はこれでよいですか？",
		);
		expect(run.routed[0]).toContain("escalation new --task");
		// Idle before the note is in its conversation: not over.
		run.forks.observe([agentAs({ id: anAgentId("fork-1"), status: "idle" })]);
		await tick();
		expect(run.closed).toEqual([]);
		// Its reply to the note: never read again, closed with both words.
		run.asked.set("fork-1", entryId("m2"));
		await run.finish("fork-1", "!13 で上げた");
		expect(read).toHaveLength(1);
		expect(run.routed).toHaveLength(1);
		expect(run.closed).toEqual(["fork-1"]);
		expect(run.overs).toHaveLength(1);
		const done = run.logs.find((line) => line.includes("fork-1 done"));
		expect(done).toContain("マスター、%7 の方針はこれでよいですか？");
		expect(done).toContain("(システムの指摘への返事) !13 で上げた");
	});

	it("closes a fork whose words are only its record, as before", async () => {
		const run = pool({ readWords: () => Promise.resolve("record") });
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(12), taskId(7), "はい")),
		);
		await tick();
		await run.finish("fork-1", "!12 を代理回答した");
		expect(run.closed).toEqual(["fork-1"]);
		expect(run.routed).toEqual([]);
	});

	it("closes a fork whose words could not be checked, and raises them as a trouble", async () => {
		const run = pool({
			readWords: () =>
				Promise.reject(
					new WordsUnread("no_profile", "短い問いに使えるプロファイルがない"),
				),
		});
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(12), taskId(7), "はい")),
		);
		await tick();
		await run.finish("fork-1", "マスターへ: 確認してください");
		expect(run.closed).toEqual(["fork-1"]);
		expect(run.routed).toEqual([]);
		expect(run.unread).toHaveLength(1);
		const [words] = run.unread[0]!;
		expect(words.failure.kind).toBe("no_profile");
		expect(words.text).toBe("マスターへ: 確認してください");
		expect(words.who).toContain("!12 の対応");
	});

	it("closes a fork told whose note was not taken, on the turn it had", async () => {
		const run = pool({
			readWords: () => Promise.resolve("master"),
			routerSend: () => Promise.resolve({ kind: "failed" }),
		});
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(12), taskId(7), "はい")),
		);
		await tick();
		run.asked.set("fork-1", entryId("m1"));
		await run.finish("fork-1", "マスターへ: 確認してください");
		run.forks.observe([agentAs({ id: anAgentId("fork-1"), status: "idle" })]);
		await tick();
		expect(run.closed).toEqual(["fork-1"]);
		expect(run.unread.map(([one]) => one.failure.kind)).toEqual(["not_taken"]);
	});

	it("reads no turn that ended with no words", async () => {
		const read: string[] = [];
		const run = pool({
			readWords: (text) => {
				read.push(text);
				return Promise.resolve("master");
			},
		});
		run.forks.offer(
			ORCH,
			delivery(answered(escalationId(12), taskId(7), "はい")),
		);
		await tick();
		await run.finish("fork-1", "   ");
		expect(run.closed).toEqual(["fork-1"]);
		expect(read).toEqual([]);
	});
});
