import { SAVING_FORK_CAP } from "./mode.js";
import { ANSWER_SPREAD, promptedWords } from "./events.js";
import { describe, expect, it } from "vitest";
import { DEFAULT_ORCHESTRATOR } from "../../model/orchestratorSettings.js";
import { guiAgentCli } from "../agent/conversation/hostCommand.js";
import { resumedSession, withSession } from "../agent/conversation/resume.js";
import type { OrchestratorEvent } from "./events.js";
import {
	FAILED_HOLD_MS,
	FORK_CAP,
	ForkPool,
	NoRouterSession,
	SESSION_INIT_TRIES,
	forkActivity,
	ROUTER_FLAG,
	SUMMARY_BATCH,
	forkArgs,
	forkMessage,
	forkSubject,
	handledWhileQueued,
	forksSession,
	routerSummaryMessage,
	summaryLine,
	type ForkAgentNow,
	type ForkDelivery,
	type ForkPorts,
} from "./forks.js";
import { TaskStore } from "./taskStore.js";
import { taskRef } from "../../model/plan.js";
import { OrchestratorService, type LiveAgent } from "./orchestratorService.js";

const ORCH = "orch-0000";
const WORKER = "a1b2c3d4-0000-4000-8000-000000000000";
const SESSION = "11111111-2222-4333-8444-555555555555";
const tick = async () => {
	for (let at = 0; at < 5; at++)
		await new Promise((done) => setTimeout(done, 0));
};

function answered(id: number, task: number, text: string): OrchestratorEvent {
	return {
		type: "human.answered",
		task: { id: task },
		escalationId: id,
		title: "q",
		agents: [],
		answers: [{ text }],
	};
}

function needs(task: number): OrchestratorEvent {
	return {
		type: "task.needs_handling",
		subject: { kind: "task", task: { id: task, title: `t${String(task)}` } },
		breach: { clause: "needs_handling" },
	};
}

function delivery(...events: OrchestratorEvent[]): ForkDelivery {
	return { texts: events.map((one) => JSON.stringify(one)), events };
}

/** A pool on fake ports: forks start at once, each a fake agent. */
function pool(
	options: {
		enabled?: boolean;
		problem?: string;
		startFails?: boolean;
		/** The router has no session until `state.session` is set. */
		sessionless?: boolean;
		stale?: (events: readonly OrchestratorEvent[], queuedAt: number) => boolean;
		/** How many may run at once (saving's cap), for a delivery's events. */
		cap?: (events: readonly OrchestratorEvent[]) => number;
		/** Whether a delivery about these subjects is held (its task 処理中). */
		holds?: (subjects: ReadonlySet<string>) => boolean;
		/** Which deliveries are about a pinned task. */
		pinned?: (events: readonly OrchestratorEvent[]) => boolean;
	} = {},
) {
	const inits: string[] = [];
	const personDropped: OrchestratorEvent[] = [];
	const dropped: OrchestratorEvent[] = [];
	const started: { id: string; label: string; text: string }[] = [];
	const closed: string[] = [];
	const routed: string[] = [];
	const summaries = new Map<string, string | undefined>();
	const timers: { ms: number; run: () => void; live: boolean }[] = [];
	const state = {
		enabled: options.enabled ?? true,
		session: options.sessionless !== true,
	};
	const ports: ForkPorts = {
		...(options.cap === undefined ? {} : { cap: options.cap }),
		...(options.pinned === undefined ? {} : { pinned: options.pinned }),
		...(options.holds === undefined ? {} : { holds: options.holds }),
		enabled: () => state.enabled,
		problem: () => options.problem,
		start: (request) => {
			if (options.startFails === true)
				return Promise.reject(new Error("no session yet"));
			if (!state.session)
				return Promise.reject(
					new NoRouterSession("the orchestrator has no session yet"),
				);
			const id = `fork-${String(started.length + 1)}`;
			started.push({ id, label: request.label, text: request.text });
			return Promise.resolve(id);
		},
		finished: (id) => Promise.resolve(summaries.get(id)),
		close: (id) => closed.push(id),
		deliver: (_agent, text) => routed.push(text),
		...(options.stale === undefined ? {} : { stale: options.stale }),
		dropped: (events) => dropped.push(...events),
		needsSession: (id) => inits.push(id),
		droppedByPerson: (events) => personDropped.push(...events),
		setTimer: (ms, run) => {
			const timer = { ms, run, live: true };
			timers.push(timer);
			return { cancel: () => (timer.live = false) };
		},
	};
	const forks = new ForkPool(ports);
	/** Fork `id` works, then ends its turn saying `text`. */
	const finish = async (id: string, text: string | undefined) => {
		summaries.set(id, text);
		const now = (status: string): ForkAgentNow[] =>
			started.map((one) => ({
				id: one.id,
				status: one.id === id ? status : "working",
			}));
		forks.observe(now("working"));
		forks.observe(now("idle"));
		await tick();
	};
	return {
		forks,
		started,
		closed,
		routed,
		timers,
		state,
		finish,
		dropped,
		inits,
		personDropped,
	};
}

describe("the fork's arguments", () => {
	it("fork the session, never resume it in place", async () => {
		expect(forkArgs(SESSION)).toEqual(["--resume", SESSION, "--fork-session"]);
		expect(forksSession(forkArgs(SESSION))).toBe(true);
		expect(forksSession(["--resume", SESSION])).toBe(false);
		expect(() => forkArgs("--continue")).toThrow(/not a session/u);
	});

	it("are the orchestrator's profile flags with the fork after them, in stream-json", async () => {
		const profile = {
			kind: "claude" as const,
			command: "/usr/bin/claude",
			args: [
				"--permission-mode",
				"auto",
				"--model",
				"opus",
				...forkArgs(SESSION),
			],
			env: new Map<string, string>(),
		};
		const cli = guiAgentCli(profile);
		expect(cli.args.slice(0, 7)).toEqual([
			"--permission-mode",
			"auto",
			"--model",
			"opus",
			"--resume",
			SESSION,
			"--fork-session",
		]);
		expect(cli.args).toContain("stream-json");
		// Nothing reads the fork as a launch that resumed the orchestrator's session.
		expect(resumedSession("claude", profile.args)).toBeUndefined();
		// Its restart goes on with its own session, and forks nothing again.
		expect(withSession("claude", profile.args, ["--resume", "own"])).toEqual([
			"--permission-mode",
			"auto",
			"--model",
			"opus",
			"--resume",
			"own",
		]);
	});
});

describe("the words", () => {
	it("label each delivery for the Sidebar and its summary", async () => {
		expect(forkSubject([answered(12, 7, "はい")])).toEqual({
			key: "!12",
			label: "!12 の対応",
		});
		expect(forkSubject([needs(3)]).label).toBe(
			"%3 [task.needs_handling] の対応",
		);
		expect(forkSubject([needs(3), needs(4)]).label).toBe("イベント 2 件の対応");
	});

	it("put the person's words first, then DevHub's note and the pending summaries", async () => {
		const text = forkMessage(
			{ texts: ["!12 「承認する」"], events: [answered(12, 7, "承認する")] },
			ORCH,
			["[リーダー] !11: 担当に渡した"],
		);
		expect(text.startsWith("!12 「承認する」\n\n— DevHub より:")).toBe(true);
		expect(text).toContain(`メインリーダーは ${ORCH}`);
		// How a fork ends is the charter's, which it inherits.
		expect(text).not.toContain(ROUTER_FLAG);
		expect(text.endsWith("[リーダー] !11: 担当に渡した")).toBe(true);
	});

	it("flatten and cut a summary", async () => {
		expect(summaryLine("!12", "決めた\n\n渡した")).toBe(
			"[リーダー] !12: 決めた / 渡した",
		);
		expect(summaryLine("!12", undefined)).toBe("[リーダー] !12: (要約なし)");
		expect(summaryLine("k", "x".repeat(2000)).length).toBeLessThan(620);
		expect(routerSummaryMessage(["[リーダー] a: b"])).toMatch(/処理済み/u);
	});
});

describe("the pool", () => {
	it("queues one delivery once: the same one offered again while it waits is that fork's", async () => {
		const run = pool();
		run.forks.offer(ORCH, delivery(answered(12, 7, "はい")));
		await tick();
		// A fork is on !12: the next two wait behind it, and are the same.
		expect(run.forks.offer(ORCH, delivery(answered(12, 7, "続き")))).toBe(true);
		expect(run.forks.offer(ORCH, delivery(answered(12, 7, "続き")))).toBe(true);
		expect(
			run.forks.list().filter((one) => one.state === "queued"),
		).toHaveLength(1);
		// A different one is its own.
		run.forks.offer(ORCH, delivery(answered(12, 7, "別")));
		expect(
			run.forks.list().filter((one) => one.state === "queued"),
		).toHaveLength(2);
	});

	it("forks each delivery, closes the row when its turn ends, and keeps the summary for the next fork", async () => {
		const run = pool();
		expect(run.forks.offer(ORCH, delivery(answered(12, 7, "はい")))).toBe(true);
		await tick();
		expect(run.started.map((one) => one.label)).toEqual(["!12 の対応"]);
		expect(run.routed).toEqual([]);
		await run.finish("fork-1", "%7 の担当に承認を渡した");
		expect(run.closed).toEqual(["fork-1"]);
		expect(run.forks.pending).toEqual([
			"[リーダー] !12: %7 の担当に承認を渡した",
		]);
		// Not the router yet: the next fork carries it.
		expect(run.routed).toEqual([]);
		run.forks.offer(ORCH, delivery(answered(13, 8, "いいえ")));
		await tick();
		expect(run.started[1]!.text).toContain(
			"[リーダー] !12: %7 の担当に承認を渡した",
		);
	});

	it("tells the router the summaries once SUMMARY_BATCH gather, or one asks for it — never on a clock", async () => {
		const run = pool();
		for (let n = 1; n <= SUMMARY_BATCH; n++) {
			run.forks.offer(ORCH, delivery(answered(n, n, "はい")));
			await tick();
			await run.finish(`fork-${String(n)}`, `done ${String(n)}`);
		}
		expect(run.routed).toHaveLength(1);
		expect(run.routed[0]!.split("\n")).toHaveLength(SUMMARY_BATCH + 1);
		expect(run.forks.pending).toEqual([]);

		run.forks.offer(ORCH, delivery(answered(50, 50, "方針変更")));
		await tick();
		await run.finish(
			`fork-${String(SUMMARY_BATCH + 1)}`,
			`記録した\n${ROUTER_FLAG} 以後の PR は draft で`,
		);
		expect(run.routed).toHaveLength(2);

		run.forks.offer(ORCH, delivery(answered(51, 51, "はい")));
		await tick();
		await run.finish(`fork-${String(SUMMARY_BATCH + 2)}`, "渡した");
		expect(run.routed).toHaveLength(2);
		// No quiet timer: nothing wakes the router on a clock.
		expect(run.timers.filter((one) => one.live)).toEqual([]);
		expect(run.forks.pending).toEqual(["[リーダー] !51: 渡した"]);
	});

	it("piggybacks the pending summaries on a turn the router takes of its own", async () => {
		const run = pool();
		run.forks.offer(ORCH, delivery(answered(1, 1, "はい")));
		await tick();
		await run.finish("fork-1", "渡した");
		expect(run.routed).toEqual([]);
		// The router idle: nothing.
		run.forks.observe([{ id: ORCH, status: "idle" }]);
		expect(run.routed).toEqual([]);
		// The person talks to it: the summaries go, right after its turn.
		run.forks.observe([{ id: ORCH, status: "working" }]);
		expect(run.routed).toHaveLength(1);
		expect(run.routed[0]).toContain("[リーダー] !1: 渡した");
		run.forks.observe([{ id: ORCH, status: "working" }]);
		expect(run.routed).toHaveLength(1);
	});

	it("runs at most saving's cap at once, and more when the cap rises", async () => {
		const cap = { now: SAVING_FORK_CAP };
		const run = pool({ cap: () => cap.now });
		for (let n = 1; n <= FORK_CAP + 1; n++)
			run.forks.offer(ORCH, delivery(answered(n, n, "はい")));
		await tick();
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
				events.some(
					(one) =>
						one.type === "task.needs_handling" &&
						one.subject.kind === "task" &&
						one.subject.task.id === 9,
				),
		});
		run.forks.offer(ORCH, delivery(needs(1)));
		run.forks.offer(ORCH, delivery(needs(2)));
		run.forks.offer(ORCH, delivery(needs(3)));
		run.forks.offer(ORCH, delivery(needs(4)));
		await tick();
		expect(run.started.map((one) => one.label)).toEqual([
			"%1 [task.needs_handling] の対応",
			"%2 [task.needs_handling] の対応",
		]);
		// 2/2: the pinned task's line starts anyway, behind the waiting ones.
		run.forks.offer(ORCH, delivery(needs(9)));
		await tick();
		expect(run.started.map((one) => one.label).at(-1)).toBe(
			"%9 [task.needs_handling] の対応",
		);
		expect(run.started).toHaveLength(3);
		// 3/2 → 2/2: still full, nothing else starts.
		await run.finish("fork-1", "ok");
		expect(run.started).toHaveLength(3);
		// 2/2 → 1/2: exactly one of the rest.
		await run.finish("fork-2", "ok");
		expect(run.started.map((one) => one.label).slice(3)).toEqual([
			"%3 [task.needs_handling] の対応",
		]);
	});

	it("starts a pinned delivery past the cap ahead of an older ordinary one", async () => {
		const run = pool({
			cap: () => 1,
			pinned: (events) =>
				events.some(
					(one) =>
						one.type === "task.needs_handling" &&
						one.subject.kind === "task" &&
						one.subject.task.id === 9,
				),
		});
		run.forks.offer(ORCH, delivery(needs(1)));
		await tick();
		run.forks.offer(ORCH, delivery(needs(2)));
		run.forks.offer(ORCH, delivery(needs(9)));
		await tick();
		expect(run.started.map((one) => one.label)).toEqual([
			"%1 [task.needs_handling] の対応",
			"%9 [task.needs_handling] の対応",
		]);
	});

	// The master: saving, "0/2 of 3" — handlers free, and nothing ran. A
	// pinned task's waiting delivery took a place in the cap even while its
	// own task held it (処理中): two such filled saving's two, and every other
	// delivery — a worker's escalation to screen among them — waited on
	// places nobody could use.
	it("a pinned delivery held by anything but the cap holds no place: the rest get the free handlers, and the board says why each waits", async () => {
		const pinnedTask = (events: readonly OrchestratorEvent[]) =>
			events.some(
				(one) =>
					one.type === "task.needs_handling" &&
					one.subject.kind === "task" &&
					(one.subject.task.id === 8 || one.subject.task.id === 9),
			);
		const busy = new Set(["task 8", "task 9"]);
		const run = pool({
			cap: () => SAVING_FORK_CAP,
			pinned: pinnedTask,
			holds: (subjects) => [...subjects].some((one) => busy.has(one)),
		});
		run.forks.offer(ORCH, delivery(needs(9)));
		run.forks.offer(ORCH, delivery(needs(8)));
		run.forks.offer(ORCH, delivery(needs(1)));
		await tick();
		expect(run.started.map((one) => one.label)).toEqual([
			"%1 [task.needs_handling] の対応",
		]);
		const queued = run.forks.list().filter((one) => one.state === "queued");
		expect(queued.map((one) => one.held)).toEqual([
			expect.stringMatching(/処理中/u),
			expect.stringMatching(/処理中/u),
		]);
		// Its task stops: the pinned ones go, past the cap.
		busy.clear();
		run.forks.pump();
		await tick();
		expect(run.started).toHaveLength(3);
	});

	it("says why a delivery waits when every slot is taken", async () => {
		const run = pool({ cap: () => 1 });
		run.forks.offer(ORCH, delivery(needs(1)));
		run.forks.offer(ORCH, delivery(needs(2)));
		await tick();
		expect(run.forks.list().find((one) => one.state === "queued")?.held).toBe(
			"every leader slot is taken (1/1)",
		);
	});

	it("keeps a pinned task's deliveries one at a time per subject", async () => {
		const run = pool({
			pinned: () => true,
		});
		run.forks.offer(ORCH, delivery(needs(9)));
		run.forks.offer(ORCH, delivery(answered(9, 9, "はい")));
		await tick();
		expect(run.started).toHaveLength(1);
	});

	it("runs at most FORK_CAP at once and queues the rest", async () => {
		const run = pool();
		for (let n = 1; n <= FORK_CAP + 2; n++)
			run.forks.offer(ORCH, delivery(answered(n, n, "はい")));
		await tick();
		expect(run.started).toHaveLength(FORK_CAP);
		expect(
			run.forks.list().filter((one) => one.state === "queued"),
		).toHaveLength(2);
		await run.finish("fork-1", "ok");
		expect(run.started).toHaveLength(FORK_CAP + 1);
	});

	it("holds a delivery about a task a running fork is on; other tasks go in parallel", async () => {
		const run = pool();
		run.forks.offer(ORCH, delivery(answered(1, 7, "はい")));
		run.forks.offer(ORCH, delivery(needs(7)));
		run.forks.offer(ORCH, delivery(needs(8)));
		await tick();
		expect(run.started.map((one) => one.label)).toEqual([
			"!1 の対応",
			"%8 [task.needs_handling] の対応",
		]);
		await run.finish("fork-1", "ok");
		expect(run.started.map((one) => one.label).at(-1)).toBe(
			"%7 [task.needs_handling] の対応",
		);
	});

	it("runs the queue first come, first served, but the person's words go ahead; still behind a fork on their task", async () => {
		const run = pool();
		for (let n = 1; n <= FORK_CAP; n++)
			run.forks.offer(ORCH, delivery(needs(n)));
		run.forks.offer(ORCH, delivery(needs(10)));
		run.forks.offer(ORCH, delivery(needs(11)));
		// The person answers on task 20 (free) and task 1 (a fork is on it).
		run.forks.offer(ORCH, delivery(answered(5, 1, "はい")));
		run.forks.offer(ORCH, delivery(answered(6, 20, "はい")));
		await tick();
		expect(run.started).toHaveLength(FORK_CAP);
		// A slot frees on task 2: !5 is still behind task 1, !6 goes.
		await run.finish("fork-2", "ok");
		expect(run.started.map((one) => one.label).at(-1)).toBe("!6 の対応");
		await run.finish("fork-1", "ok");
		expect(run.started.map((one) => one.label).at(-1)).toBe("!5 の対応");
		// Then the rest, in the order they came.
		await run.finish("fork-3", "ok");
		expect(run.started.map((one) => one.label).at(-1)).toBe(
			"%10 [task.needs_handling] の対応",
		);
	});

	it("drops a delivery that went stale while it waited, before its fork starts, and says so", async () => {
		const gone = new Set<number>();
		const run = pool({
			stale: (events) =>
				events.every(
					(one) =>
						one.type === "task.needs_handling" &&
						gone.has(one.subject.kind === "task" ? one.subject.task.id : 0),
				),
		});
		for (let n = 1; n <= FORK_CAP + 1; n++)
			run.forks.offer(ORCH, delivery(needs(n)));
		await tick();
		expect(run.started).toHaveLength(FORK_CAP);
		// Task 4 got an agent at work while it waited.
		gone.add(FORK_CAP + 1);
		await run.finish("fork-1", "ok");
		expect(run.started).toHaveLength(FORK_CAP);
		expect(run.dropped).toEqual([needs(FORK_CAP + 1)]);
		expect(run.forks.list().some((one) => one.state === "queued")).toBe(false);
	});

	it("drops a queued delivery another handler handled while it waited: a task it acted on, an escalation it settled", async () => {
		const handled = new Map<string, number>();
		const run = pool({
			stale: (events, queuedAt) =>
				events.every((one) =>
					handledWhileQueued(one, queuedAt, (key) => handled.get(key)),
				),
		});
		for (let n = 1; n <= FORK_CAP; n++)
			run.forks.offer(ORCH, delivery(needs(n)));
		// Waiting: task 9's needs_handling, and the person's answer to !5.
		run.forks.offer(ORCH, delivery(needs(9)));
		run.forks.offer(ORCH, delivery(answered(5, 8, "B でいい")));
		await tick();
		expect(run.started).toHaveLength(FORK_CAP);
		// fork-1's handler, on task 1, also nudged task 9's agent and
		// withdrew !5, which its answer settled.
		const later = Date.now() + 1000;
		handled.set("task 9", later);
		handled.set("escalation 5", later);
		await run.finish("fork-1", "ok");
		await run.finish("fork-2", "ok");
		await tick();
		expect(run.dropped).toEqual([answered(5, 8, "B でいい"), needs(9)]);
		expect(run.forks.list().some((one) => one.state === "queued")).toBe(false);
	});

	it("keeps what a handler acted on only before it was queued, and what no handler touched", () => {
		const at = 1_000;
		const handled = new Map([
			["task 9", at - 1],
			["escalation 5", at + 1],
		]);
		const read = (key: string) => handled.get(key);
		expect(handledWhileQueued(needs(9), at, read)).toBe(false);
		expect(handledWhileQueued(needs(3), at, read)).toBe(false);
		expect(handledWhileQueued(answered(5, 8, "x"), at, read)).toBe(true);
		expect(handledWhileQueued(answered(6, 8, "x"), at, read)).toBe(false);
		expect(
			handledWhileQueued(
				{ type: "human.new_request", text: "x" } as never,
				at,
				() => at + 1,
			),
		).toBe(false);
	});

	it("forks while the router is in a turn of its own", async () => {
		const run = pool();
		run.forks.observe([{ id: ORCH, status: "working" }]);
		run.forks.offer(ORCH, delivery(answered(1, 7, "はい")));
		await tick();
		expect(run.started).toHaveLength(1);
	});

	it("falls back to the router: setting off, a problem, init, a failed start, a fork gone", async () => {
		const off = pool({ enabled: false });
		expect(off.forks.offer(ORCH, delivery(answered(1, 1, "x")))).toBe(false);
		const codex = pool({ problem: "a codex orchestrator has no session" });
		expect(codex.forks.offer(ORCH, delivery(answered(1, 1, "x")))).toBe(false);
		const init = pool();
		expect(init.forks.offer(ORCH, delivery({ type: "devhub.init" }))).toBe(
			false,
		);

		const failing = pool({ startFails: true });
		const one = delivery(answered(1, 1, "x"));
		expect(failing.forks.offer(ORCH, one)).toBe(true);
		await tick();
		expect(failing.routed).toEqual(one.texts);

		const gone = pool();
		const two = delivery(answered(2, 2, "y"));
		gone.forks.offer(ORCH, two);
		await tick();
		gone.forks.observe([{ id: "fork-1", status: "working" }]);
		gone.forks.observe([]);
		await tick();
		// One that ran is held for the person, shown failed with why …
		expect(gone.routed).toEqual([]);
		expect(gone.forks.list()).toMatchObject([
			{
				key: "fork-1",
				state: "failed",
				failure: "its agent went before it summarised",
				routed: false,
			},
		]);
		// … and goes to the router after the hold.
		const hold = gone.timers.find(
			(one) => one.live && one.ms === FAILED_HOLD_MS,
		)!;
		hold.run();
		expect(gone.routed).toEqual(two.texts);
		// Routed: off the list, as a finished background task is.
		expect(gone.forks.list()).toEqual([]);
		expect(gone.forks.routeFailed("fork-1")).toBe(false);
	});

	it("takes more for an answer's handler: while it waits, starts, runs; not once it has ended", async () => {
		const waiting = pool({ cap: () => 0 });
		waiting.forks.offer(ORCH, delivery(answered(3, 3, "z")));
		expect(waiting.forks.followUp(3, "more")).toBe(true);
		expect(waiting.forks.deliveries().waiting).toHaveLength(1);
		expect(waiting.forks.followUp(4, "more")).toBe(false);

		const run = pool();
		run.forks.offer(ORCH, delivery(answered(3, 3, "z")));
		// Starting: sent once it has.
		expect(run.forks.followUp(3, "early")).toBe(true);
		expect(run.routed).toEqual([]);
		await tick();
		expect(run.routed).toEqual(["early"]);
		expect(run.forks.followUp(3, "late")).toBe(true);
		expect(run.routed).toEqual(["early", "late"]);
		await run.finish("fork-1", "done");
		expect(run.forks.followUp(3, "after")).toBe(false);
	});

	it("sends a failed fork's delivery to the router when the person asks, once", async () => {
		const run = pool();
		const one = delivery(answered(3, 3, "z"));
		run.forks.offer(ORCH, one);
		await tick();
		run.forks.observe([{ id: "fork-1", status: "working" }]);
		run.forks.observe([{ id: "fork-1", status: "error" }]);
		await tick();
		expect(run.forks.list()[0]).toMatchObject({
			state: "failed",
			agentId: "fork-1",
			failure: "its agent failed",
		});
		expect(run.forks.routeFailed("fork-1")).toBe(true);
		expect(run.routed).toEqual(one.texts);
		expect(run.forks.routeFailed("fork-1")).toBe(false);
		// The hold is cancelled: nothing goes twice.
		for (const timer of run.timers) if (timer.live) timer.run();
		expect(run.routed).toEqual(one.texts);
	});
});

describe("what the screen shows", () => {
	it("lists every fork in delivery order, with its state, times, activity and summary", async () => {
		let now = 1_000;
		const activities = new Map<string, string>([
			["fork-1", "Bash: devhub --tell status %7"],
		]);
		const started: string[] = [];
		const forks = new ForkPool({
			enabled: () => true,
			problem: () => undefined,
			start: () => {
				started.push(`fork-${String(started.length + 1)}`);
				return Promise.resolve(started.at(-1)!);
			},
			finished: () => Promise.resolve("渡した"),
			activity: (id) => Promise.resolve(activities.get(id)),
			close: () => undefined,
			deliver: () => undefined,
			now: () => now,
		});
		for (let n = 1; n <= FORK_CAP + 1; n++)
			forks.offer(ORCH, delivery(answered(n, n, "はい")));
		await tick();
		now = 4_000;
		forks.observe(started.map((id) => ({ id, status: "working" })));
		await tick();
		const [first, , , last] = forks.list();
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
			started.map((id) => ({
				id,
				status: id === "fork-1" ? "idle" : "working",
			})),
		);
		await tick();
		// Done: off the list at once, as a background task leaves its list;
		// its summary is the router's.
		expect(forks.pending).toEqual(["[リーダー] !1: 渡した"]);
		// The one that waited for a slot starts in the freed one, in its place.
		expect(forks.list().map((one) => one.key)).toEqual(
			Array.from({ length: FORK_CAP }, (_, at) => `fork-${String(at + 2)}`),
		);
	});

	it("says what a fork is doing off its transcript: its running call, else its last line", async () => {
		const tool = (status: string) =>
			({
				kind: "tool",
				id: "t",
				parent: null,
				title: "Bash: devhub --tell board",
				status,
			}) as never;
		const said = (markdown: string) =>
			({
				kind: "assistant",
				id: "a",
				parent: null,
				blocks: [{ kind: "text", markdown }],
				streaming: false,
			}) as never;
		expect(forkActivity([said("見ます"), tool("running")])).toBe(
			"Bash: devhub --tell board",
		);
		expect(
			forkActivity([tool("succeeded"), said("確かめた\n\n%7 に渡す")]),
		).toBe("%7 に渡す");
		expect(forkActivity([said("x".repeat(200))])!.length).toBe(80);
		expect(forkActivity([])).toBeUndefined();
	});
});

describe("the service with forks", () => {
	function world(
		options: {
			forkDeliveries?: boolean;
			/** A launch: off, the router restored with no session yet. */
			launch?: boolean;
			/** The invariant held over the task agents (`task.idle`). */
			invariant?: boolean;
			/** Every fork fails to launch. */
			startFails?: boolean;
			/** The ports' `transcript`. */
			transcript?: (agentId: string) => Promise<string | undefined>;
			/** The mode it starts in; absent: full (off for a launch). */
			mode?: "full" | "saving" | "off";
		} = {},
	) {
		const router = { session: options.launch !== true };
		const to: [string, string][] = [];
		const clock = { now: 1_000_000 };
		const sent: string[] = [];
		const started: { label: string; text: string }[] = [];
		const agents: LiveAgent[] = [
			{
				id: ORCH,
				name: "orchestrator",
				workspaceId: "w",
				workspaceLabel: "w",
				status: "idle",
				stopping: false,
			},
		];
		const service = new OrchestratorService({
			store: TaskStore.inMemory(),
			agents: () => agents,
			gateRule: () => false,
			settings: () => ({
				...DEFAULT_ORCHESTRATOR,
				event_prompt: "{EVENT}",
				fork_deliveries: options.forkDeliveries ?? true,
			}),
			startProblem: () => undefined,
			deliver: (agent, text) => {
				sent.push(text);
				to.push([agent, text]);
			},
			publish: () => undefined,
			forks: {
				problem: () => undefined,
				start: (request) => {
					if (options.startFails === true)
						return Promise.reject(new Error("claude: spawn failed"));
					if (!router.session)
						return Promise.reject(
							new NoRouterSession("the orchestrator has no session yet"),
						);
					started.push(request);
					agents.push({
						id: `fork-${String(started.length)}`,
						name: request.label,
						workspaceId: "w",
						workspaceLabel: "w",
						status: "idle",
						stopping: false,
					});
					return Promise.resolve(`fork-${String(started.length)}`);
				},
				finished: () => Promise.resolve("task の担当に渡した"),
				close: () => undefined,
			},
			mode: options.mode ?? (options.launch === true ? "off" : "full"),
			...(options.transcript === undefined
				? {}
				: { transcript: options.transcript }),
			now: () => clock.now,
			...(options.invariant === true
				? {
						invariant: () => ({
							items: [],
							agents: agents
								.filter((one) => one.id === WORKER)
								.map((one) => ({
									id: one.id,
									name: one.name,
									ws: "w",
									workspaceId: "w",
									managed: true,
									status: one.status,
									stopping: false,
								})),
						}),
					}
				: {}),
		});
		/** Fork `id` takes a turn: working, then idle. */
		const turn = async (id: string) => {
			const at = agents.findIndex((one) => one.id === id);
			agents[at] = { ...agents[at]!, status: "working" };
			service.observe();
			agents[at] = { ...agents[at]!, status: "idle" };
			service.observe();
			await tick();
		};
		return { service, sent, started, agents, router, clock, to, turn };
	}

	const BODY =
		"## 決めてほしいこと\nどうするか\n\n## マスターに聞く理由\n本番の挙動が変わり、取り消せない";

	it("a clean restart: the handler at work waits for the new orchestrator, init goes to it, the plan is untouched", async () => {
		const run = world();
		run.service.assign(ORCH);
		run.service.observe();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answer(one.id, "承認する");
		await tick();
		expect(run.started).toHaveLength(1);
		const plan = JSON.stringify(run.service.tasks());
		// Stopped: the handler's delivery waits, the queue kept through release.
		expect(run.service.requeueHandlers()).toBe(1);
		run.service.carryAcrossRestart();
		run.agents.splice(
			run.agents.findIndex((agent) => agent.id === ORCH),
			1,
		);
		run.service.release();
		run.to.length = 0;
		const fresh = "orch-new";
		run.agents.push({
			id: fresh,
			name: "orchestrator",
			workspaceId: "w",
			workspaceLabel: "w",
			status: "idle",
			stopping: false,
		});
		run.service.assign(fresh);
		run.service.observe();
		await tick();
		expect(
			run.to.some(
				([agent, text]) => agent === fresh && text.includes("[devhub.init]"),
			),
		).toBe(true);
		expect(run.to.every(([agent]) => agent === fresh)).toBe(true);
		// The answer is handled again, once, as a fork of the new one.
		expect(run.started).toHaveLength(2);
		expect((run.started[1] as { orchestratorId?: string }).orchestratorId).toBe(
			fresh,
		);
		expect(run.started[1]!.label).toBe(`!${String(one.id)} の対応`);
		expect(JSON.stringify(run.service.tasks())).toBe(plan);
		// Closed and gone from the store: the delivery carries the answer.
		expect(run.service.escalations().map((esc) => esc.id)).not.toContain(
			one.id,
		);
	});

	it("raises a handler that could not start as a DevHub bug, once per task: repeats are counted on it", async () => {
		const run = world({ startFails: true });
		run.service.assign(ORCH);
		run.service.observe();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answer(one.id, "承認する");
		await tick();
		await tick();
		const bugs = () =>
			run.service
				.escalations()
				.filter((esc) => esc.title.startsWith("DevHub の不具合"));
		expect(bugs().map((esc) => esc.rule)).toEqual([
			`devhub-bug handler_start_failed %${String(task.id)}`,
		]);
		expect(bugs()[0]!.question.markdown).toContain("claude: spawn failed");
		// The same again: no second escalation, its count goes up.
		run.service.events.dispatch({
			type: "custom.retry",
			text: `%${String(task.id)}`,
		});
		run.service.events.dispatch({
			type: "human.new_request",
			task: { id: task.id, title: "移行" },
			text: "もう一度",
		} as OrchestratorEvent);
		await tick();
		await tick();
		expect(bugs()).toHaveLength(1);
		expect(bugs()[0]!.repeats?.count).toBe(2);
	});

	it("sends init to the orchestrator, and forks an answer instead of sending it", async () => {
		const run = world();
		run.service.assign(ORCH);
		run.service.observe();
		expect(run.sent.join("\n")).toContain("[devhub.init]");
		run.sent.length = 0;
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answer(one.id, "承認する");
		await tick();
		// The router is only told of it, as of a fork's work.
		expect(run.sent).toEqual([
			expect.stringMatching(
				/\[リーダー\] !1: マスターが答えた \(別のリーダーが処理する。中継は要らない\): 「承認する」$/u,
			),
		]);
		expect(run.started).toHaveLength(1);
		expect(run.started[0]!.label).toBe(`!${String(one.id)} の対応`);
		expect(
			run.started[0]!.text.startsWith(`!${String(one.id)} 「承認する」`),
		).toBe(true);
		expect(run.service.isFork("fork-1")).toBe(true);
		// Its turn: working, then idle — the summary is kept for the router.
		run.agents[1] = { ...run.agents[1]!, status: "working" };
		run.service.observe();
		run.agents[1] = { ...run.agents[1]!, status: "idle" };
		run.service.observe();
		await tick();
		expect(run.service.forks().pending).toEqual([
			`[リーダー] !${String(one.id)}: task の担当に渡した`,
		]);
	});

	it("never binds the router or a fork to a task", async () => {
		const run = world({ invariant: true });
		run.service.assign(ORCH);
		run.service.observe();
		run.agents.push({
			id: WORKER,
			name: "worker",
			workspaceId: "w",
			workspaceLabel: "w",
			status: "idle",
			stopping: false,
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
			agentId: WORKER,
		});
		await run.service.answer(one.id, "承認する");
		await tick();
		expect(run.service.isFork("fork-1")).toBe(true);
		const other = run.service.newTask({ title: "別件" });
		for (const leader of [ORCH, "fork-1"]) {
			expect(() => run.service.bindTask(other.id, [leader])).toThrow(/leader/u);
			expect(run.service.task(other.id)?.agents).toEqual([]);
		}
	});

	it("shows an answered task 確認中 while its fork handles the answer, and 放置 (said) the instant the fork ends with nothing moving", async () => {
		const run = world({ invariant: true });
		run.service.assign(ORCH);
		run.service.observe();
		run.agents.push({
			id: WORKER,
			name: "worker",
			workspaceId: "w",
			workspaceLabel: "w",
			status: "idle",
			stopping: false,
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
			agentId: WORKER,
		});
		const stalled = () =>
			run.service.taskWire(run.service.task(task.id)!).needsAction ===
			"not_blocked";
		const state = () => run.service.taskStates().get(task.id)?.kind;
		await run.service.answer(one.id, "承認する");
		await tick();
		expect(run.started).toHaveLength(1);
		const fork = run.agents.findIndex((one) => one.id === "fork-1");
		// The fork works on it for half an hour: no stall, however long.
		run.agents[fork] = { ...run.agents[fork]!, status: "working" };
		run.service.observe();
		run.clock.now += 30 * 60_000;
		run.service.observe();
		expect(stalled()).toBe(false);
		// 確認中 from the handler's delivery: the answered question is gone.
		expect(state()).toBe("checking");
		expect(run.service.escalations()).toEqual([]);
		// It ended and nothing moves the task: 放置, said at once — no grace.
		run.agents[fork] = { ...run.agents[fork]!, status: "idle" };
		run.service.observe();
		await tick();
		run.service.observe();
		expect(stalled()).toBe(true);
	});

	it("holds deliveries about a task 処理中 in the event queue while its agent works, and go to a handler once it stops", async () => {
		const run = world({ invariant: true });
		run.service.assign(ORCH);
		run.service.observe();
		run.agents.push({
			id: WORKER,
			name: "worker",
			workspaceId: "w",
			workspaceLabel: "w",
			status: "working",
			stopping: false,
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.observe();
		const one = run.service.raise({
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
			agentId: WORKER,
		});
		await run.service.answer(one.id, "承認する");
		await tick();
		run.service.observe();
		// Held: its agent works, so no handler starts, and it shows 処理中.
		expect(run.started).toHaveLength(0);
		expect(run.service.taskStates().get(task.id)?.kind).toBe("processing");
		const at = run.agents.findIndex((agent) => agent.id === WORKER);
		run.agents[at] = { ...run.agents[at]!, status: "idle" };
		run.service.observe();
		await tick();
		// Released: the handler is on it now (確認中).
		expect(run.started).toHaveLength(1);
		expect(run.service.taskStates().get(task.id)?.kind).toBe("checking");
	});

	it("puts the check queue on the board: handlers running of their cap, none with fork_deliveries off", async () => {
		const on = world();
		on.service.assign(ORCH);
		on.service.observe();
		expect(on.service.wire().plan.run?.checks).toEqual({
			running: on.started.length,
			limit: FORK_CAP,
			waiting: expect.any(Number),
		});
		const off = world({ forkDeliveries: false });
		off.service.assign(ORCH);
		off.service.observe();
		expect(off.service.wire().plan.run?.checks).toBeUndefined();
	});

	it("with fork_deliveries off, sends the answer to the orchestrator as before", async () => {
		const run = world({ forkDeliveries: false });
		run.service.assign(ORCH);
		run.service.observe();
		run.sent.length = 0;
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answer(one.id, "承認する");
		await tick();
		expect(run.started).toEqual([]);
		expect(run.sent).toEqual([
			`!${String(one.id)} 「承認する」\n${ANSWER_SPREAD}`,
		]);
	});
	describe("a state still holding when its fork's turn ended", () => {
		/** A task nobody is on: task.idle, forked. */
		async function unowned(more: Parameters<typeof world>[0] = {}) {
			const run = world({ invariant: true, ...more });
			run.service.assign(ORCH);
			run.service.observe();
			const task = run.service.newTask({ title: "移行" });
			run.clock.now += 61_000;
			run.service.observe();
			run.service.events.flush();
			await tick();
			expect(run.started.map((one) => one.label)).toEqual([
				`%${String(task.id)} [task.needs_handling] の対応`,
			]);
			return { run, task };
		}
		const followUps = (run: ReturnType<typeof world>, id = "fork-1") =>
			run.to.filter(([agent, text]) => agent === id && text.includes("追跡"));

		const labels = (run: ReturnType<typeof world>) =>
			run.started.map((one) => one.label);
		// No clock moves: full sends the retry the moment it is queued.
		const settleAll = async (run: ReturnType<typeof world>) => {
			await tick();
			run.service.observe();
			run.service.events.flush();
			await tick();
		};

		it("re-queues task.needs_handling exactly once, at once, for a fresh handler, with no follow-up in the spent one", async () => {
			const { run, task } = await unowned();
			await run.turn("fork-1");
			await settleAll(run);
			expect(followUps(run)).toHaveLength(0);
			expect(run.service.isFork("fork-1")).toBe(false);
			const label = `%${String(task.id)} [task.needs_handling] の対応`;
			expect(labels(run)).toEqual([label, label]);
		});

		it("raises a rule-based escalation after a second fruitless pass, then sends nothing more", async () => {
			const { run, task } = await unowned();
			await run.turn("fork-1");
			await settleAll(run);
			// The second look asks why nothing moved, to recover or escalate.
			expect(run.started[1]!.text).toContain(promptedWords());
			await run.turn("fork-2");
			await settleAll(run);
			const raised = run.service
				.escalations()
				.filter((one) => one.byDevhub === true);
			// One escalation, in the one shape: the problem, the transcript, リトライ.
			expect(raised.map((one) => one.rule)).toEqual([
				`devhub-bug neglected %${String(task.id)}`,
			]);
			const retry = raised[0]!;
			expect(retry).toMatchObject({
				taskId: task.id,
				recommendation: { option: "リトライ", reversible: true },
				question: { options: ["リトライ"] },
			});
			expect(retry.question.markdown).toMatch(/^## 問題\n/u);
			expect(retry.title).toContain("放置のまま");
			for (let pass = 0; pass < 5; pass++) await settleAll(run);
			expect(labels(run)).toHaveLength(2);
			expect(run.service.taskStates().get(task.id)).toEqual({ kind: "answer" });
			run.clock.now += 31 * 60_000;
			await settleAll(run);
			expect(
				labels(run).filter((one) => one.includes("task.needs_handling")),
			).toHaveLength(2);
			// DevHub never closes it.
			expect(run.service.escalation(retry.id)?.withdrawn).toBeUndefined();
		});

		it("starts over at 未見 once the person answers リトライする", async () => {
			const { run } = await unowned();
			await run.turn("fork-1");
			await settleAll(run);
			await run.turn("fork-2");
			await settleAll(run);
			expect(labels(run)).toHaveLength(2);
			for (const one of run.service
				.escalations()
				.filter((esc) => esc.byDevhub === true))
				if (run.service.escalation(one.id) !== undefined)
					run.service.withdraw(one.id, "リトライする");
			await settleAll(run);
			// 未見: a plain line again, then the prompted one.
			expect(labels(run)).toHaveLength(3);
			expect(run.started[2]!.text).not.toContain(promptedWords());
			await run.turn("fork-3");
			await settleAll(run);
			expect(labels(run)).toHaveLength(4);
			expect(run.started[3]!.text).toContain(promptedWords());
		});

		it("climbs the same ladder while off: the line held, never dropped, never looped", async () => {
			const { run, task } = await unowned();
			run.service.setMode("off");
			await run.turn("fork-1");
			await settleAll(run);
			// Held in the queue: 確認待ち N, not 放置.
			expect(run.service.taskStates().get(task.id)?.kind).toBe("pending");
			expect(labels(run)).toHaveLength(1);
		});

		const neglectedOf = (run: ReturnType<typeof world>) =>
			run.service
				.escalations()
				.find((one) => one.rule?.startsWith("devhub-bug neglected"));

		it("attaches the transcript of the task's last leader, just before", async () => {
			const read: string[] = [];
			const { run } = await unowned({
				transcript: (agentId) => {
					read.push(agentId);
					return Promise.resolve(`${agentId} が読んだだけ`);
				},
			});
			await run.turn("fork-1");
			await settleAll(run);
			await run.turn("fork-2");
			await settleAll(run);
			expect(read).toEqual(["fork-2"]);
			const raised = run.service.escalation(neglectedOf(run)!.id)!;
			expect(raised.question.markdown).toContain("## 直前のトランスクリプト");
			expect(raised.question.markdown).toContain("fork-2 が読んだだけ");
		});

		it("says so when the transcript cannot be read", async () => {
			const { run } = await unowned({
				transcript: () => Promise.reject(new Error("conversation gone")),
			});
			await run.turn("fork-1");
			await settleAll(run);
			await run.turn("fork-2");
			await settleAll(run);
			expect(
				run.service.escalation(neglectedOf(run)!.id)!.question.markdown,
			).toContain("のトランスクリプトを読めなかった: conversation gone");
		});

		it("runs the task's state again on リトライ", async () => {
			const { run } = await unowned();
			await run.turn("fork-1");
			await settleAll(run);
			await run.turn("fork-2");
			await settleAll(run);
			expect(labels(run)).toHaveLength(2);
			await run.service.answer(neglectedOf(run)!.id, "リトライ");
			await settleAll(run);
			expect(labels(run)).toHaveLength(3);
		});

		it("climbs the same ladder in saving: a look, a prompted look, then the escalations", async () => {
			const { run, task } = await unowned({ mode: "saving" });
			await run.turn("fork-1");
			await settleAll(run);
			// No interval in saving: the prompted look goes at once, as in full.
			expect(run.started[1]!.text).toContain(promptedWords());
			await run.turn("fork-2");
			await settleAll(run);
			expect(run.service.taskStates().get(task.id)).toEqual({ kind: "answer" });
			expect(labels(run)).toHaveLength(2);
		});

		// task 73's acceptance: mode off + one pinned task is driven on.
		it("(1) off + a pin: the sweep queues the pinned task and it goes out, the rest held", async () => {
			const { run, task } = await unowned();
			run.service.setMode("off");
			run.service.setPinned(task.id, true);
			const other = run.service.newTask({ title: "ほか" });
			await run.turn("fork-1");
			await settleAll(run);
			// The pinned one: looked at again, at once, in off.
			expect(labels(run)).toHaveLength(2);
			expect(run.started[1]!.text).toContain(promptedWords());
			// The other: in the queue, held (確認待ち N), never 放置.
			expect(run.service.taskStates().get(other.id)?.kind).toBe("pending");
		});

		it("(2) a handler that only writes a memo still leaves the task queued again: no fingerprint, no #said stops it", async () => {
			const { run, task } = await unowned();
			run.service.setMode("off");
			run.service.setPinned(task.id, true);
			// The first handler retitles it, and ends.
			run.service.editTask(task.id, { title: "読んだ" });
			await run.turn("fork-1");
			await settleAll(run);
			expect(labels(run)).toHaveLength(2);
			expect(run.started[1]!.text).toContain(promptedWords());
			// The second does the same: the ladder ends in escalations, not silence.
			run.service.editTask(task.id, { title: "また読んだ" });
			await run.turn("fork-2");
			await settleAll(run);
			expect(run.service.taskStates().get(task.id)?.kind).toBe("answer");
			// リトライする: back in the queue again.
			for (const one of run.service
				.escalations()
				.filter((esc) => esc.byDevhub === true))
				if (run.service.escalation(one.id) !== undefined)
					run.service.withdraw(one.id, "リトライする");
			await settleAll(run);
			expect(labels(run)).toHaveLength(3);
		});

		it("gets none once the state cleared", async () => {
			const { run, task } = await unowned();
			run.service.completeTask(task.id, "不要");
			await run.turn("fork-1");
			expect(followUps(run)).toEqual([]);
		});

		it("gets none when something moved it meanwhile — the fork, or the person", async () => {
			const { run, task } = await unowned();
			run.service.editTask(task.id, { title: "マスターが書いた" });
			await run.turn("fork-1");
			expect(followUps(run)).toEqual([]);
		});

		it("gets none while off", async () => {
			const { run } = await unowned();
			run.service.setMode("off");
			await run.turn("fork-1");
			expect(followUps(run)).toEqual([]);
		});

		it("gets none for a gate.check answered with task gate wait", async () => {
			const run = world({ invariant: true });
			run.service.assign(ORCH);
			run.service.observe();
			const task = run.service.newTask({ title: "後続" });
			const gate = run.service.newGate({
				conditions: [{ kind: "external", what: "Bob の承認" }],
				by: { kind: "party", name: "human: Bob" },
				before: [taskRef(task.id)],
			});
			run.clock.now = run.service.plan().checkDueAt(gate.id)! + 1;
			run.service.observe();
			run.service.events.flush();
			await tick();
			const at = run.started.findIndex((one) =>
				one.label.includes("gate.check"),
			);
			expect(at).toBeGreaterThanOrEqual(0);
			const id = `fork-${String(at + 1)}`;
			run.service.waitGate(gate.id, "Slack: まだ返事なし");
			await run.turn(id);
			expect(followUps(run, id)).toEqual([]);
		});
	});
	describe("an escalation's cause, recorded by DevHub", () => {
		const ask = (
			run: ReturnType<typeof world>,
			task: number,
			raisedBy?: string,
		) =>
			run.service.raise({
				recommendation: { text: "承認する", reversible: true },
				taskId: task,
				title: "本番DB",
				markdown: BODY,
				...(raisedBy === undefined ? {} : { raisedBy }),
			});

		it("records the delivery the fork that raised it was handling, and its follow-up", async () => {
			const run = world({ invariant: true });
			run.service.assign(ORCH);
			run.service.observe();
			const task = run.service.newTask({ title: "移行" });
			run.clock.now += 61_000;
			run.service.observe();
			run.service.events.flush();
			await tick();
			expect(ask(run, task.id, "fork-1").cause).toEqual({
				kinds: ["task.needs_handling"],
				words: `task.needs_handling %${String(task.id)}`,
				fork: "fork-1",
			});
		});

		it("records what the router was last sent when the router raises it, else its conversation; unknown otherwise", async () => {
			// Off: nothing has gone to the router yet — the person talks to it.
			const quiet = world({ forkDeliveries: false, launch: true });
			quiet.service.assign(ORCH);
			const first = quiet.service.newTask({ title: "移行" });
			expect(ask(quiet, first.id, ORCH).cause).toEqual({
				kinds: ["router"],
				words: "リーダー (マスターとの会話)",
			});
			const run = world({ forkDeliveries: false, invariant: true });
			run.service.assign(ORCH);
			run.service.observe();
			const other = run.service.newTask({ title: "別件" });
			run.clock.now += 61_000;
			run.service.observe();
			run.service.events.flush();
			const cause = ask(run, other.id, ORCH).cause!;
			expect(cause.words.startsWith("リーダー: ")).toBe(true);
			expect(cause.fork).toBeUndefined();
			const third = run.service.newTask({ title: "三つ目" });
			expect(ask(run, third.id, "someone-else").cause).toEqual({
				kinds: ["unknown"],
				words: "unknown",
			});
		});
	});
});

describe("a router with no session to fork", () => {
	it("holds what comes, asks for init once, and starts the forks once the router's init turn ended", async () => {
		const run = pool({ sessionless: true });
		run.forks.offer(ORCH, delivery(needs(1)));
		run.forks.offer(ORCH, delivery(answered(3, 2, "はい")));
		run.forks.offer(ORCH, delivery(needs(4)));
		await tick();
		// Nothing failed, nothing went to the router: init was asked, once.
		expect(run.inits).toEqual([ORCH]);
		expect(run.routed).toEqual([]);
		expect(run.started).toEqual([]);
		expect(run.forks.list().map((one) => one.state)).toEqual([
			"queued",
			"queued",
			"queued",
		]);
		// The person's words are marked (they go first, as ever).
		expect(run.forks.list().filter((one) => one.person === true)).toHaveLength(
			1,
		);
		// The router takes its init: a turn, then idle with a session.
		run.forks.observe([{ id: ORCH, status: "working" }]);
		await tick();
		expect(run.started).toEqual([]);
		run.state.session = true;
		run.forks.observe([{ id: ORCH, status: "idle" }]);
		await tick();
		expect(run.started.map((one) => one.label)).toHaveLength(3);
		expect(run.inits).toEqual([ORCH]);
	});

	it("asks for init again when the session is lost, and routes to the router only after SESSION_INIT_TRIES that made none", async () => {
		const run = pool({ sessionless: true });
		run.forks.offer(ORCH, delivery(needs(1)));
		await tick();
		for (let attempt = 1; attempt < SESSION_INIT_TRIES; attempt += 1) {
			run.forks.observe([{ id: ORCH, status: "working" }]);
			run.forks.observe([{ id: ORCH, status: "idle" }]);
			await tick();
		}
		expect(run.inits).toHaveLength(SESSION_INIT_TRIES);
		expect(run.routed).toEqual([]);
		run.forks.observe([{ id: ORCH, status: "working" }]);
		run.forks.observe([{ id: ORCH, status: "idle" }]);
		await tick();
		// No session after every init: it goes to the router, as before forks.
		expect(run.routed).toHaveLength(1);
		expect(run.forks.list()).toEqual([]);
	});

	it("lets the person drop a waiting delivery — their own words only when they say so — logged as theirs", async () => {
		const run = pool({ sessionless: true });
		run.forks.offer(ORCH, delivery(needs(1)));
		run.forks.offer(ORCH, delivery(answered(3, 2, "はい")));
		await tick();
		const words = run.forks.list().find((one) => one.person === true);
		const line = run.forks.list().find((one) => one.person !== true);
		expect(run.forks.dropWaiting(words!.key)).toBe("person");
		expect(run.forks.dropAllWaiting()).toEqual([line!.key]);
		expect(run.personDropped).toEqual([needs(1)]);
		expect(run.forks.dropWaiting(words!.key, { words: true })).toBe("dropped");
		expect(run.forks.list()).toEqual([]);
		expect(run.forks.dropWaiting("fork-99")).toBe("unknown");
	});
});

describe("the service at launch: the router has no session to fork yet", () => {
	it("holds what comes while off, sends init to the router itself on turning on, and forks once its turn made a session", async () => {
		const sent: string[] = [];
		const started: string[] = [];
		const router = { session: false, status: "idle" };
		const store = TaskStore.inMemory();
		// Restored: assigned before this launch, no init sent yet.
		store.setOrchestrator(ORCH);
		const service = new OrchestratorService({
			store,
			agents: () => [
				{
					id: ORCH,
					name: "orchestrator",
					workspaceId: "w",
					workspaceLabel: "w",
					status: router.status,
					stopping: false,
				},
			],
			gateRule: () => false,
			settings: () => ({
				...DEFAULT_ORCHESTRATOR,
				event_prompt: "/make-progress {EVENT}",
			}),
			startProblem: () => undefined,
			deliver: (_agent, text) => sent.push(text),
			publish: () => undefined,
			forks: {
				problem: () => undefined,
				start: (request) => {
					if (!router.session)
						return Promise.reject(
							new NoRouterSession("the orchestrator has no session yet"),
						);
					started.push(request.label);
					return Promise.resolve(`fork-${String(started.length)}`);
				},
				finished: () => Promise.resolve("済み"),
				close: () => undefined,
			},
			mode: "off",
		});
		const task = service.newTask({ title: "移行" });
		const one = service.raise({
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown:
				"## 決めてほしいこと\nどうするか\n\n## マスターに聞く理由\n本番の挙動が変わり、取り消せない",
		});
		// The person answers while off: their words go at once — to a fork,
		// which has no session to fork: held, not failed, not dropped.
		await service.answer(one.id, "承認する");
		await tick();
		expect(started).toEqual([]);
		// The router is told of it at once (a record), nothing more.
		expect(sent).toEqual([expect.stringContaining("マスターが答えた")]);
		sent.length = 0;
		expect(service.forkList().map((fork) => fork.state)).toEqual(["queued"]);
		// On: init goes to the router itself first, its skill invoked.
		service.setMode("full");
		await tick();
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatch(/^\/make-progress \[devhub\.init\]/u);
		expect(started).toEqual([]);
		// Its turn on init ends with a session: what waited is forked.
		router.status = "working";
		service.observe();
		router.session = true;
		router.status = "idle";
		service.observe();
		await tick();
		// The person's answer first; then what came on turning on.
		expect(started[0]).toBe("!1 の対応");
		expect(
			service.eventLog(50).filter((e) => e.type === "devhub.init"),
		).toHaveLength(1);
	});
});

describe("a handler waiting on its background work", () => {
	it("is ended by DevHub as if its turn ended, and its slot freed", async () => {
		const run = pool({ cap: () => 1 });
		run.forks.offer(ORCH, delivery(answered(1, 1, "はい")));
		run.forks.offer(ORCH, delivery(answered(2, 2, "はい")));
		await tick();
		expect(run.started).toHaveLength(1);
		run.forks.observe([{ id: "fork-1", status: "background" }]);
		expect(run.forks.handlerIds()).toEqual(["fork-1"]);
		expect(run.forks.endStalled("fork-1")).toBe(true);
		await tick();
		expect(run.closed).toEqual(["fork-1"]);
		expect(run.forks.handlerIds()).toEqual(["fork-2"]);
		expect(run.started).toHaveLength(2);
		expect(run.forks.endStalled("fork-1")).toBe(false);
	});
});

describe("a restart of the orchestrator", () => {
	it("puts each handler at work back in the queue, exactly once: no failure, no ladder, nothing to the router", async () => {
		const passes: OrchestratorEvent[][] = [];
		const run = pool();
		const ports = (run.forks as unknown as { ports: ForkPorts }).ports as {
			passEnded?: (events: readonly OrchestratorEvent[]) => void;
		};
		ports.passEnded = (events) => passes.push([...events]);
		expect(run.forks.offer(ORCH, delivery(needs(7)))).toBe(true);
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
		run.forks.observe([{ id: "fork-2", status: "working" }]);
		expect(run.forks.list().map((one) => one.state)).toEqual(["working"]);
		expect(run.routed).toEqual([]);
		expect(passes).toEqual([]);
	});

	it("closes a handler put back while it was still starting, and starts it once again", async () => {
		const run = pool();
		run.forks.offer(ORCH, delivery(needs(3)));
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

describe("what the person and the leaders read names roles (project-items#28)", () => {
	it("calls no one by the delivery mechanism or an old name", () => {
		const texts = [
			summaryLine("!12", "担当に渡した"),
			routerSummaryMessage([summaryLine("!12", undefined)]),
		];
		for (const text of texts) {
			expect(text).not.toMatch(/fork|ルーター|処理役|オーケストレーター/u);
		}
	});
});
