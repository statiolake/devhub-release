import { SILENT_TURN_MS } from "../../model/memberState.js";
import { SAVING_FORK_CAP } from "./mode.js";
import { answerAbout, answeredNext } from "./events.js";
import { WordsUnread, type UnreadWords } from "./leaderWords.js";
import { INJECTED_TEXTS } from "../../model/injectedTexts.js";
import { describe, expect, it } from "vitest";
import { DEFAULT_ORCHESTRATOR } from "../../model/orchestratorSettings.js";
import { guiAgentCli } from "../agent/conversation/hostCommand.js";
import { resumedSession, withSession } from "../agent/conversation/resume.js";
import type { OrchestratorEvent } from "./events.js";
import {
	FAILED_HOLD_MS,
	FORK_CAP,
	FORK_TURN_WAIT_MS,
	forkSubjects,
	forkTurnOf,
	ForkPool,
	NoRouterSession,
	SESSION_INIT_TRIES,
	forkActivity,
	forkArgs,
	forkMessage,
	forkSubject,
	handledWhileQueued,
	forksSession,
	PurposesExhausted,
	summaryLine,
	type ForkAgentNow,
	type ForkDelivery,
	type ForkPorts,
} from "./forks.js";
import { TaskStore } from "./taskStore.js";
import { taskRef } from "../../model/plan.js";
import {
	OrchestratorService,
	type LiveAgent,
	type OwnFailure,
} from "./orchestratorService.js";
import { isDraft, type Escalation } from "../../model/escalations.js";

/** A message to the main leader without the leader's memory DevHub puts after it (#329). */
const withoutMemory = (text: string): string =>
	text.split("\n\n---\n\n■ リーダーの記憶")[0]!;

/**
 * An escalation raised and shown: a draft first, shown at the next pass
 * (no raiser named: none to wait for; the task's member not running).
 */
function raiseShown(
	service: OrchestratorService,
	request: Parameters<OrchestratorService["raise"]>[0],
): Escalation {
	const drafted = service.raise(request);
	service.observe();
	const shown = service.escalation(drafted.id);
	if (shown === undefined || isDraft(shown))
		throw new Error(`!${String(drafted.id)} is still a draft`);
	return shown;
}

const ORCH = "orch-0000";
/** The heading over the master's words in the main leader's copy of an answer, as a pattern. */
const LEADER_WORDS_HEAD = INJECTED_TEXTS.answered_words.text.replace(
	/[.*+?^${}()|[\]\\]/gu,
	"\\$&",
);
const WORKER = "a1b2c3d4-0000-4000-8000-000000000000";
const SESSION = "11111111-2222-4333-8444-555555555555";
const tick = async () => {
	for (let at = 0; at < 5; at++)
		await new Promise((done) => setTimeout(done, 0));
};

function answered(id: number, task: number, text: string): OrchestratorEvent {
	return {
		type: "person.answered",
		task: { id: task },
		escalationId: id,
		title: "q",
		agents: [],
		answers: [{ text }],
	};
}

function needs(task: number): OrchestratorEvent {
	return {
		type: "task.notice",
		task: { id: task, title: `t${String(task)}` },
		text: "メンバーを付けて進める",
		conditions: [
			{
				subject: `task ${String(task)}`,
				kind: "start_member",
				marks: "none",
				text: "メンバーを付けて進める",
			},
		],
	};
}

/** The router's init, as the service offers it (`needsSession`, its start). */
const INIT: ForkDelivery = {
	texts: ["init"],
	events: [{ type: "devhub.init" }],
};

function delivery(...events: OrchestratorEvent[]): ForkDelivery {
	return { texts: events.map((one) => JSON.stringify(one)), events };
}

/** A pool on fake ports: forks start at once, each a fake agent. */
function pool(
	options: {
		enabled?: boolean;
		problem?: string;
		startFails?: boolean;
		/** Each start settles when the test says (`heldStarts`). */
		startHeld?: boolean;
		/** The router has no session until `state.session` is set. */
		sessionless?: boolean;
		stale?: (events: readonly OrchestratorEvent[], queuedAt: number) => boolean;
		/** How many may run at once (saving's cap), for a delivery's events. */
		cap?: (events: readonly OrchestratorEvent[]) => number;
		/** Whether a delivery waits for the mode to turn on. */
		offHeld?: (events: readonly OrchestratorEvent[]) => boolean;
		/** When the mode last turned on; undefined while off. */
		onSince?: () => number | undefined;
		/** Which deliveries are about a pinned task. */
		pinned?: (events: readonly OrchestratorEvent[]) => boolean;
		/** What a send to the router settles to; absent: taken at once. */
		routerSend?: () => Promise<{ written?: number } | false>;
		/** The reading of a leader turn's last words for the master (#183). */
		readWords?: ForkPorts["readWords"];
	} = {},
) {
	const inits: string[] = [];
	/** The starts waiting to settle (`startHeld`). */
	const heldStarts: {
		resolve: (id: string) => void;
		reject: (why: Error) => void;
	}[] = [];
	/** Each fork that failed, by why (`failed`). */
	const forkFailures: string[] = [];
	const personDropped: OrchestratorEvent[] = [];
	const dropped: OrchestratorEvent[] = [];
	/** What waited when the orchestrator went (`release`): not consumed. */
	const letGo: OrchestratorEvent[] = [];
	/** The events of each turn over, as the service counts their rows. */
	const overs: OrchestratorEvent[][] = [];
	/** The events of each router turn that failed (`failed`): nothing of them consumed. */
	const failedOvers: OrchestratorEvent[][] = [];
	/** The router's turns that failed, by kind. */
	const failed: string[] = [];
	const started: {
		id: string;
		label: string;
		text: string;
		pictures: readonly string[];
	}[] = [];
	const closed: string[] = [];
	const routed: string[] = [];
	/** The origin each message to the router was written with (absent: `event`). */
	const routedOrigins: (string | undefined)[] = [];
	/** The person's pictures with each message routed to the router. */
	const routedPictures: (readonly string[])[] = [];
	const summaries = new Map<string, string | undefined>();
	/** The message each fork's turn is on (`ForkTurn.asked`); absent: not said. */
	const asked = new Map<string, string>();
	const logs: string[] = [];
	/** The last words that could not be checked, with the task each was on. */
	const unread: [UnreadWords, number][] = [];
	const clock = { now: 1_000_000 };
	const timers: { ms: number; run: () => void; live: boolean }[] = [];
	const state = {
		enabled: options.enabled ?? true,
		session: options.sessionless !== true,
	};
	const ports: ForkPorts = {
		...(options.cap === undefined ? {} : { cap: options.cap }),
		...(options.pinned === undefined ? {} : { pinned: options.pinned }),
		...(options.offHeld === undefined ? {} : { offHeld: options.offHeld }),
		...(options.onSince === undefined ? {} : { onSince: options.onSince }),
		enabled: () => state.enabled,
		problem: () => options.problem,
		start: (request) => {
			if (options.startFails === true)
				return Promise.reject(new Error("no session yet"));
			if (options.startHeld === true)
				return new Promise<string>((resolve, reject) => {
					heldStarts.push({ resolve, reject });
				});
			if (!state.session)
				return Promise.reject(
					new NoRouterSession("the orchestrator has no session yet"),
				);
			const id = `fork-${String(started.length + 1)}`;
			started.push({
				id,
				label: request.label,
				text: request.text,
				pictures: request.pictures,
			});
			return Promise.resolve(id);
		},
		// Its conversation: a turn over once the test ended it (`finish`).
		finished: (id) =>
			Promise.resolve({
				...(summaries.has(id)
					? { over: true, text: summaries.get(id) }
					: { over: false, text: undefined }),
				...(asked.has(id) ? { asked: asked.get(id)! } : {}),
			}),
		...(options.readWords === undefined
			? {}
			: { readWords: options.readWords }),
		unread: (one, taskId) => unread.push([one, taskId]),
		log: (line) => logs.push(line),
		close: (id) => closed.push(id),
		now: () => clock.now,
		deliver: (_agent, text, pictures, origin) => {
			routed.push(text);
			routedOrigins.push(origin);
			routedPictures.push(pictures ?? []);
			return options.routerSend?.() ?? {};
		},
		routerFailed: (kind) => failed.push(kind),
		failed: (failure) => forkFailures.push(failure.reason),
		...(options.stale === undefined ? {} : { stale: options.stale }),
		// One port for every end (`TurnEnd`): stale, dropped by the person
		// (or the reviewer), done — each kept as the tests read it.
		over: (events, how) => {
			if (how === "stale") dropped.push(...events);
			else if (how === "failed") failedOvers.push([...events]);
			else overs.push([...events]);
			if (how === "dropped") personDropped.push(...events);
		},
		letGo: (events) => letGo.push(...events),
		// As the service does: the router's init, a turn of the pool.
		needsSession: (id) => {
			inits.push(id);
			forks.offer(id, INIT);
		},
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
	/**
	 * Every fork running has had its first response, which wrote its
	 * conversation's prompt cache: the forks of the same conversation that
	 * waited for it start — and theirs in turn, until none is left waiting
	 * on one.
	 */
	const responded = async () => {
		await tick();
		for (let count = -1; count !== started.length; ) {
			count = started.length;
			forks.observe(
				started
					.filter((one) => !closed.includes(one.id))
					.map((one) => ({
						id: one.id,
						status: "working",
						cacheWrittenAt: clock.now,
					})),
			);
			await tick();
		}
	};
	return {
		forks,
		responded,
		started,
		closed,
		routed,
		routedOrigins,
		routedPictures,
		timers,
		state,
		finish,
		summaries,
		asked,
		logs,
		unread,
		clock,
		dropped,
		letGo,
		overs,
		failedOvers,
		failed,
		inits,
		heldStarts,
		forkFailures,
		personDropped,
	};
}

describe("a quit", () => {
	it("a fork whose start fails once the pool is gone is no failure: nothing reported, routed or held", async () => {
		const run = pool({ startHeld: true });
		expect(run.forks.offer(ORCH, delivery(answered(1, 1, "x")))).toBe("fork");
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
		run.forks.offer(ORCH, delivery(answered(1, 1, "x")));
		await tick();
		run.heldStarts[0]!.reject(new Error("DevHub is quitting"));
		await tick();
		expect(run.forkFailures).toEqual([
			expect.stringContaining("DevHub is quitting"),
		]);
	});
});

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
		const cli = guiAgentCli(profile, { env: {} });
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
		expect(forkSubject([needs(3)]).label).toBe("%3 [task.notice] の対応");
		expect(forkSubject([needs(3), needs(4)]).label).toBe("イベント 2 件の対応");
	});

	it("put the person's words first, then DevHub's note — nothing of the other forks", async () => {
		const text = forkMessage(
			{ texts: ["!12 「承認する」"], events: [answered(12, 7, "承認する")] },
			ORCH,
		);
		expect(text).toBe(`!12 「承認する」\n\n(fork。メインリーダーは ${ORCH})`);
		// How a fork ends is the charter's, which it inherits; no line asks
		// the main leader for anything.
		expect(text).not.toContain("リーダーへ:");
		expect(text).not.toContain("[リーダー]");
	});

	it("flatten and cut a summary", async () => {
		expect(summaryLine("!12", "決めた\n\n渡した")).toBe(
			"[リーダー] !12: 決めた / 渡した",
		);
		expect(summaryLine("!12", undefined)).toBe("[リーダー] !12: (要約なし)");
		expect(summaryLine("k", "x".repeat(2000)).length).toBeLessThan(620);
	});
});

describe("the pool", () => {
	it("queues one delivery once: the same one offered again while it waits is that fork's", async () => {
		const run = pool();
		run.forks.offer(ORCH, delivery(answered(12, 7, "はい")));
		await tick();
		// A fork is on !12: the next two wait behind it, and are the same.
		expect(run.forks.offer(ORCH, delivery(answered(12, 7, "続き")))).toBe(
			"fork",
		);
		expect(run.forks.offer(ORCH, delivery(answered(12, 7, "続き")))).toBe(
			"fork",
		);
		expect(
			run.forks.list().filter((one) => one.state === "queued"),
		).toHaveLength(1);
		// A different one is its own.
		run.forks.offer(ORCH, delivery(answered(12, 7, "別")));
		expect(
			run.forks.list().filter((one) => one.state === "queued"),
		).toHaveLength(2);
	});

	it("forks each delivery, closes the row when its turn ends, and gives its summary to no one: not the router, not the next fork", async () => {
		const run = pool();
		expect(run.forks.offer(ORCH, delivery(answered(12, 7, "はい")))).toBe(
			"fork",
		);
		await tick();
		expect(run.started.map((one) => one.label)).toEqual(["!12 の対応"]);
		expect(run.routed).toEqual([]);
		await run.finish("fork-1", "%7 の担当に承認を渡した");
		expect(run.closed).toEqual(["fork-1"]);
		// Its summary is the log's, never the router's.
		expect(run.routed).toEqual([]);
		run.forks.offer(ORCH, delivery(answered(13, 8, "いいえ")));
		await tick();
		expect(run.started[1]!.text).not.toContain("%7 の担当に承認を渡した");
		expect(run.routed).toEqual([]);
	});

	it("closes a fork whose turn ended before it was ever seen working, once nothing is left to send it (F7)", async () => {
		const run = pool();
		run.forks.offer(ORCH, delivery(answered(12, 7, "はい")));
		await tick();
		expect(run.started.map((one) => one.id)).toEqual(["fork-1"]);
		// Its first message still queued: not over, whatever its status.
		run.forks.observe([{ id: "fork-1", status: "idle", sending: true }]);
		await tick();
		expect(run.closed).toEqual([]);
		// Taken, its turn already over in its conversation: closed, its slot freed.
		run.summaries.set("fork-1", "渡した");
		run.forks.observe([{ id: "fork-1", status: "idle" }]);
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
		run.forks.offer(ORCH, delivery(answered(12, 7, "はい")));
		await tick();
		for (let look = 0; look < 10; look += 1) {
			run.clock.now += 3_000;
			run.forks.observe([{ id: "fork-1", status: "idle" }]);
			await tick();
		}
		expect(run.closed).toEqual([]);
		expect(run.forks.leaderTurnIds()).toEqual(["fork-1"]);
		// It runs its turn, then ends it: closed with what it said.
		run.forks.observe([{ id: "fork-1", status: "working" }]);
		run.summaries.set("fork-1", "渡した");
		run.clock.now += 3_000;
		run.forks.observe([{ id: "fork-1", status: "idle" }]);
		await tick();
		expect(run.closed).toEqual(["fork-1"]);
		expect(run.routed).toEqual([]);
	});

	it("fails a fork that never runs its turn, loudly: held for the person, never closed as done with no summary", async () => {
		const failed: string[] = [];
		const run = pool();
		const ports = (run.forks as unknown as { ports: ForkPorts }).ports as {
			failed?: ForkPorts["failed"];
		};
		ports.failed = (failure) => failed.push(failure.reason);
		run.forks.offer(ORCH, delivery(answered(12, 7, "はい")));
		await tick();
		run.forks.observe([{ id: "fork-1", status: "idle" }]);
		await tick();
		run.clock.now += FORK_TURN_WAIT_MS;
		run.forks.observe([{ id: "fork-1", status: "idle" }]);
		await tick();
		expect(failed).toEqual([
			expect.stringContaining("no turn on its delivery ended"),
		]);
		expect(
			run.forks.list().find((one) => one.agentId === "fork-1"),
		).toMatchObject({ state: "failed" });
	});

	it("tells the router nothing of a screening fork: its verdict is on the escalation", async () => {
		const run = pool();
		const screening: OrchestratorEvent = {
			type: "devhub.screening",
			task: { id: 7 },
			escalationId: 12,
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
			task: { id: 7 },
			escalationId: 12,
			text: "メンバーが !12「x」(proceed, %7) を上げた",
			conditions: [],
		};
		expect([...forkSubjects([screening])]).toEqual(["task 7"]);
		const run = pool();
		run.forks.offer(ORCH, delivery(needs(7)));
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
			run.forks.offer(ORCH, delivery(answered(n, n, "はい")));
			await tick();
			await run.finish(
				`fork-${String(n)}`,
				n === 9
					? "記録した\nリーダーへ: 以後の PR は draft で"
					: `done ${String(n)}`,
			);
		}
		// The person talks to it: still nothing piggybacks on its turn.
		run.forks.observe([{ id: ORCH, status: "working" }]);
		expect(run.routed).toEqual([]);
		// No quiet timer: nothing wakes the router on a clock.
		expect(run.timers.filter((one) => one.live)).toEqual([]);
	});

	it("runs at most saving's cap at once, and more when the cap rises", async () => {
		const cap = { now: SAVING_FORK_CAP };
		const run = pool({ cap: () => cap.now });
		for (let n = 1; n <= FORK_CAP + 1; n++)
			run.forks.offer(ORCH, delivery(answered(n, n, "はい")));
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
		run.forks.offer(ORCH, delivery(needs(1)));
		run.forks.offer(ORCH, delivery(needs(2)));
		run.forks.offer(ORCH, delivery(needs(3)));
		run.forks.offer(ORCH, delivery(needs(4)));
		await run.responded();
		expect(run.started.map((one) => one.label)).toEqual([
			"%1 [task.notice] の対応",
			"%2 [task.notice] の対応",
		]);
		// 2/2: the pinned task's line starts anyway, behind the waiting ones.
		run.forks.offer(ORCH, delivery(needs(9)));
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
		run.forks.offer(ORCH, delivery(needs(1)));
		await run.responded();
		run.forks.offer(ORCH, delivery(needs(2)));
		run.forks.offer(ORCH, delivery(needs(9)));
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
			offHeld: (events) => off && pinnedTask(events),
		});
		run.forks.offer(ORCH, delivery(needs(9)));
		run.forks.offer(ORCH, delivery(needs(8)));
		run.forks.offer(ORCH, delivery(needs(1)));
		await run.responded();
		expect(run.started.map((one) => one.label)).toEqual([
			"%1 [task.notice] の対応",
		]);
		const queued = run.forks.list().filter((one) => one.state === "queued");
		expect(queued.map((one) => one.held)).toEqual([
			expect.stringMatching(/the mode is off/u),
			expect.stringMatching(/the mode is off/u),
		]);
		// The hold lifts: the pinned ones go, past the cap.
		off = false;
		run.forks.pump();
		await run.responded();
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
		run.forks.offer(ORCH, delivery(answered(1, 7, "はい")));
		run.forks.offer(ORCH, delivery(needs(7)));
		run.forks.offer(ORCH, delivery(needs(8)));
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
			run.forks.offer(ORCH, delivery(needs(n)));
			await run.responded();
		}
		run.forks.offer(ORCH, delivery(needs(10)));
		run.forks.offer(ORCH, delivery(needs(11)));
		// The person answers on task 20 (free) and task 1 (a fork is on it).
		run.forks.offer(ORCH, delivery(answered(5, 1, "はい")));
		run.forks.offer(ORCH, delivery(answered(6, 20, "はい")));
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
			run.forks.offer(ORCH, delivery(needs(n)));
		await run.responded();
		expect(run.started).toHaveLength(FORK_CAP);
		// Task 4 got an agent at work while it waited.
		gone.add(FORK_CAP + 1);
		await run.finish("fork-1", "ok");
		expect(run.started).toHaveLength(FORK_CAP);
		expect(run.dropped).toEqual([needs(FORK_CAP + 1)]);
		expect(run.forks.list().some((one) => one.state === "queued")).toBe(false);
		// Dropped stale, it was no turn: nothing of it is counted.
		expect(run.overs).toEqual([[needs(1)]]);
	});

	it("says a turn over, for its rows to be counted, when it ends — not when it starts, nor while it runs", async () => {
		const run = pool();
		run.forks.offer(ORCH, delivery(needs(1)));
		await run.responded();
		expect(run.started).toHaveLength(1);
		run.forks.observe([{ id: "fork-1", status: "working" }]);
		await run.responded();
		expect(run.overs).toEqual([]);
		await run.finish("fork-1", "ok");
		expect(run.overs).toEqual([[needs(1)]]);
		// The person dropping one waiting: over too, it was theirs to drop.
		for (let n = 2; n <= FORK_CAP + 2; n++)
			run.forks.offer(ORCH, delivery(needs(n)));
		await run.responded();
		const waiting = run.forks.list().find((one) => one.state === "queued");
		expect(waiting).toBeDefined();
		run.forks.dropWaiting(waiting!.key);
		expect(run.overs.at(-1)).toEqual([needs(FORK_CAP + 2)]);
	});

	it("carries what waits, runs and is held until its turn is over: the person's answer is consumed there, never on the way", async () => {
		const run = pool();
		const isAnswer = (event: OrchestratorEvent) =>
			event.type === "person.answered" && event.escalationId === 5;
		// Each fork's first response in before the next: they run together.
		for (let n = 1; n <= FORK_CAP; n++) {
			run.forks.offer(ORCH, delivery(needs(n)));
			await run.responded();
		}
		run.forks.offer(ORCH, delivery(answered(5, 9, "B でいい")));
		await run.responded();
		// Waiting for a slot: carried, not over.
		expect(run.forks.list().at(-1)?.state).toBe("queued");
		expect(run.forks.carrying(isAnswer)).toBe(true);
		await run.finish("fork-1", "ok");
		// Running: still carried.
		expect(run.started.at(-1)?.label).toBe("!5 の対応");
		expect(run.forks.carrying(isAnswer)).toBe(true);
		expect(run.overs).toEqual([[needs(1)]]);
		await run.finish("fork-4", "ok");
		// Over: told while still carried, then gone.
		expect(run.overs.at(-1)).toEqual([answered(5, 9, "B でいい")]);
		expect(run.forks.carrying(isAnswer)).toBe(false);
	});

	it("lets what waits go with its orchestrator, said and told, nothing consumed: a clean restart keeps it", async () => {
		const logs: string[] = [];
		const run = pool();
		(
			run.forks as unknown as { ports: { log?: (line: string) => void } }
		).ports.log = (line) => logs.push(line);
		// Each fork's first response in before the next: they run together.
		for (let n = 1; n <= FORK_CAP; n++) {
			run.forks.offer(ORCH, delivery(needs(n)));
			await run.responded();
		}
		run.forks.offer(ORCH, delivery(answered(5, 9, "B でいい")));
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
		expect(run.letGo).toEqual([answered(5, 9, "B でいい")]);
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
		const handled = new Map<string, number>();
		const run = pool({
			stale: (events, queuedAt) =>
				events.every((one) =>
					handledWhileQueued(one, queuedAt, (key) => handled.get(key)),
				),
		});
		// Each fork's first response in before the next: they run together.
		for (let n = 1; n <= FORK_CAP; n++) {
			run.forks.offer(ORCH, delivery(needs(n)));
			await run.responded();
		}
		// Waiting: task 9's start, and the person's answer to !5.
		run.forks.offer(ORCH, delivery(needs(9)));
		run.forks.offer(ORCH, delivery(answered(5, 8, "B でいい")));
		await run.responded();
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
				{ type: "person.new_request", text: "x" } as never,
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

	it("closes a router turn whose words were never taken in SILENT_TURN_MS, whatever the router's status: once, as router_turn_unseen", async () => {
		const run = pool({
			enabled: false,
			routerSend: () => new Promise(() => undefined),
		});
		expect(run.forks.offer(ORCH, delivery(needs(1)))).toBe("router");
		for (let look = 0; look < 200; look += 1) {
			run.clock.now += 60_000;
			run.forks.observe([{ id: ORCH, status: "error" }]);
			await tick();
		}
		expect(run.failed).toEqual(["router_turn_unseen"]);
		// Told as failed: its rows said, what the person gave still due.
		expect(run.overs).toEqual([]);
		expect(run.failedOvers).toEqual([[needs(1)]]);
		expect(run.forks.list()).toEqual([]);
	});

	it("watches the router only while the mode is on: off, its silence is no failure; on again, counted from the turn-on", async () => {
		const mode: { on?: number } = {};
		const run = pool({
			enabled: false,
			routerSend: () => new Promise(() => undefined),
			onSince: () => mode.on,
		});
		expect(run.forks.offer(ORCH, delivery(needs(1)))).toBe("router");
		const look = async (minutes: number) => {
			for (let one = 0; one < minutes; one += 1) {
				run.clock.now += 60_000;
				run.forks.observe([{ id: ORCH, status: "idle" }]);
				await tick();
			}
		};
		// Off: far past SILENT_TURN_MS, nothing said, the turn still open.
		await look(60);
		expect(run.failed).toEqual([]);
		expect(run.forks.list()).toHaveLength(1);
		// On: the silence counts from now, not from the words.
		mode.on = run.clock.now;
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
		expect(untaken.forks.offer(ORCH, delivery(needs(1)))).toBe("router");
		untaken.forks.observe([{ id: ORCH, status: "idle" }]);
		await tick();
		untaken.forks.observe([]);
		await tick();
		expect(untaken.forks.list()).toEqual([]);
		expect(untaken.overs).toEqual([]);
		expect(untaken.failed).toEqual([]);
		expect(
			untaken.forks.carries({
				subject: "task 1",
				kind: "start_member",
				marks: "none",
			}),
		).toBe(false);

		const taken = pool({ enabled: false });
		expect(taken.forks.offer(ORCH, delivery(needs(1)))).toBe("router");
		taken.forks.observe([{ id: ORCH, status: "working" }]);
		await tick();
		taken.forks.observe([]);
		await tick();
		expect(taken.forks.list()).toEqual([]);
		expect(taken.overs).toEqual([[needs(1)]]);
		expect(taken.failed).toEqual([]);
	});

	it("falls back to the router: setting off, a problem, init, a failed start, a fork gone", async () => {
		const off = pool({ enabled: false });
		expect(off.forks.offer(ORCH, delivery(answered(1, 1, "x")))).toBe("router");
		const codex = pool({ problem: "a codex orchestrator has no session" });
		expect(codex.forks.offer(ORCH, delivery(answered(1, 1, "x")))).toBe(
			"router",
		);
		const init = pool();
		expect(init.forks.offer(ORCH, delivery({ type: "devhub.init" }))).toBe(
			"router",
		);

		const failing = pool({ startFails: true });
		const one = delivery(answered(1, 1, "x"));
		expect(failing.forks.offer(ORCH, one)).toBe("fork");
		await tick();
		expect(failing.routed).toEqual(one.texts);
		// A delivery the router takes itself is DevHub's events, not a report.
		expect(failing.routedOrigins).toEqual(one.texts.map(() => undefined));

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
		// Routed: the router carries it now, on its own pane.
		expect(gone.forks.list()).toMatchObject([
			{ key: "fork-1", agentId: ORCH, state: "working" },
		]);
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
			finished: () => Promise.resolve({ over: true, text: "渡した" }),
			activity: (id) => Promise.resolve(activities.get(id)),
			close: () => undefined,
			deliver: () => ({}),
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
		// Done: off the list at once, as a background task leaves its list.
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

describe("a fork's turn, from its conversation", () => {
	const user = (text: string) =>
		({ kind: "user", id: text, parent: null, text, images: [] }) as never;
	const said = (markdown: string) =>
		({
			kind: "assistant",
			id: markdown,
			parent: null,
			blocks: [{ kind: "text", markdown }],
			streaming: false,
		}) as never;
	const ended = { kind: "turn-end", id: "end" } as never;

	it("is over only once a turn ended after its last message, and says only what came after it", () => {
		// The router's conversation it was forked from, then its delivery.
		const history = [user("前の依頼"), said("ルーターの返事"), ended];
		expect(forkTurnOf([])).toEqual({ over: false, text: undefined });
		// Its delivery typed, nothing more: not over, nothing said — never
		// the router's last words.
		expect(forkTurnOf([...history, user("/make-progress …")])).toEqual({
			over: false,
			text: undefined,
			asked: "/make-progress …",
		});
		expect(
			forkTurnOf([...history, user("/make-progress …"), said("見ている")]),
		).toEqual({
			over: false,
			text: "見ている",
			asked: "/make-progress …",
			did: "[assistant] 見ている",
		});
		expect(
			forkTurnOf([
				...history,
				user("/make-progress …"),
				said("送り返した"),
				ended,
			]),
		).toEqual({
			over: true,
			text: "送り返した",
			asked: "/make-progress …",
			// What it did on its delivery (its account, kept on the rung it
			// took: statiolake/devhub#253) — never the router's past.
			did: "[assistant] 送り返した",
		});
		expect(forkTurnOf([...history, user("/make-progress …"), ended])).toEqual({
			over: true,
			text: undefined,
			asked: "/make-progress …",
		});
		// The delivery recorded as the command line it invokes.
		const command = {
			kind: "command",
			id: "c",
			parent: null,
			line: "/make-progress …",
			output: undefined,
			failed: false,
		} as never;
		expect(forkTurnOf([...history, command])).toEqual({
			over: false,
			text: undefined,
			asked: "c",
		});
		expect(forkTurnOf([...history, command, said("判定した"), ended])).toEqual({
			over: true,
			text: "判定した",
			asked: "c",
			did: "[assistant] 判定した",
		});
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
			/** No profile can run a fork while this says so (`PurposesExhausted`). */
			exhausted?: () => boolean;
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
		/** DevHub's own failures on the アプリ内通知, by key. */
		const notices = new Map<string, OwnFailure>();
		const agents: LiveAgent[] = [
			{
				id: ORCH,
				name: "orchestrator",
				workspaceId: "w",
				workspaceLabel: "w",
				status: "idle",
				stopping: false,
				presentation: "gui",
			},
		];
		const service = new OrchestratorService({
			store: TaskStore.inMemory(),
			report: (key, failure) => {
				notices.set(key, failure);
			},
			resolve: (key) => {
				notices.delete(key);
			},
			// Every agent here is DevHub's own, a managed Claude agent
			// (`followOf`), unless the test says otherwise.
			agents: () =>
				agents.map((one) => ({ managed: true, kind: "claude", ...one })),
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
				return {};
			},
			publish: () => undefined,
			forks: {
				problem: () => undefined,
				start: (request) => {
					if (options.startFails === true)
						return Promise.reject(new Error("claude: spawn failed"));
					if (options.exhausted?.() === true)
						return Promise.reject(
							new PurposesExhausted(
								"no profile can run a leader",
								clock.now + 3_600_000,
								[
									{
										profile: "claude-max",
										provider: "anthropic",
										why: "上限に達した",
										until: clock.now + 3_600_000,
									},
								],
							),
						);
					if (!router.session)
						return Promise.reject(
							new NoRouterSession("the orchestrator has no session yet"),
						);
					started.push(request);
					// Its first message queued, as DevHub's start leaves it.
					agents.push({
						id: `fork-${String(started.length)}`,
						name: request.label,
						workspaceId: "w",
						workspaceLabel: "w",
						status: "idle",
						stopping: false,
						presentation: "gui",
						sending: true,
					});
					return Promise.resolve(`fork-${String(started.length)}`);
				},
				finished: () =>
					Promise.resolve({ over: true, text: "task の担当に渡した" }),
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
		return {
			service,
			sent,
			started,
			agents,
			router,
			clock,
			to,
			turn,
			notices,
		};
	}

	const BODY =
		"## 決めてほしいこと\nどうするか\n\n## マスターに聞く理由\n本番の挙動が変わり、取り消せない";

	it("a clean restart: the handler at work waits for the new orchestrator, init goes to it, the plan is untouched", async () => {
		const run = world();
		run.service.assign(ORCH);
		run.service.observe();
		const task = run.service.newTask({ title: "移行" });
		const one = raiseShown(run.service, {
			origin: "leader",
			kind: "question",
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
		expect(run.service.requeueLeaderTurns()).toBe(1);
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
			presentation: "gui",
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
		// One init: the start's own, a turn of the pool.
		expect(
			run.to.filter(([, text]) => text.includes("[devhub.init]")),
		).toHaveLength(1);
		// The answer is handled again, once, as a fork of the new one.
		expect(run.started).toHaveLength(2);
		expect((run.started[1] as { orchestratorId?: string }).orchestratorId).toBe(
			fresh,
		);
		expect(run.started[1]!.label).toBe(`!${String(one.id)} の対応`);
		expect(JSON.stringify(run.service.tasks())).toBe(plan);
		// Closed, kept answered: the delivery carries the answer.
		expect(run.service.board().find((esc) => esc.id === one.id)?.state).toBe(
			"answered",
		);
	});

	it("says no usable profile while the pool is held, as DevHub's own failure on the アプリ内通知: no escalation, no task waits on it, it stands past its hour, 「再試行」 tries now, and it is taken down once nothing holds", async () => {
		let exhausted = true;
		const run = world({ exhausted: () => exhausted });
		run.service.assign(ORCH);
		run.service.observe();
		const task = run.service.newTask({ title: "移行" });
		const notice = () => run.notices.get("orchestrator:no_profile");
		run.service.events.dispatch({
			type: "custom.check",
			text: `%${String(task.id)}`,
		});
		await tick();
		await tick();
		run.service.observe();
		expect(notice()?.summary).toContain("使えるプロファイルがありません");
		expect(notice()?.detail).toContain("claude-max (anthropic): 上限に達した");
		expect(notice()?.retry).toBeDefined();
		// Not an escalation, and no task waits on the person for it.
		expect(
			run.service.board().filter((one) => one.origin === "devhub"),
		).toEqual([]);
		expect(run.service.taskStates().get(task.id)?.kind).not.toBe("answer");
		// Level: the same one while the pool is held, past any hour.
		run.clock.now += 2 * 3_600_000;
		run.service.observe();
		expect([...run.notices.keys()]).toEqual(["orchestrator:no_profile"]);
		// 「再試行」 while still exhausted: tried now, held again, said again.
		notice()!.retry!();
		await tick();
		await tick();
		run.service.observe();
		expect(notice()?.detail).toContain("claude-max (anthropic): 上限に達した");
		// A profile usable again: 「再試行」 starts it, and the notice goes.
		exhausted = false;
		notice()!.retry!();
		await tick();
		await tick();
		run.service.observe();
		expect(notice()).toBeUndefined();
	});

	it("says a handler with no task that could not start as DevHub's own failure on the アプリ内通知, once while it stands, never an escalation", async () => {
		const run = world({ startFails: true });
		run.service.assign(ORCH);
		run.service.observe();
		for (let again = 0; again < 3; again += 1) {
			run.service.events.dispatch({ type: "custom.check", text: "x" });
			await tick();
			await tick();
		}
		const keys = [...run.notices.keys()];
		expect(keys).toEqual([
			expect.stringMatching(/^orchestrator:step:handler_start_failed:/u),
		]);
		expect(run.notices.get(keys[0]!)?.summary).toContain(
			"起動できませんでした",
		);
		expect(run.notices.get(keys[0]!)?.retry).toBeDefined();
		expect(
			run.service.board().filter((one) => one.origin === "devhub"),
		).toEqual([]);
		expect(run.service.tasks().filter((one) => one.tracking === true)).toEqual(
			[],
		);
	});

	it("says a handler that could not start, about its task, as DevHub's own failure on the アプリ内通知, once while it stands; the task's escalations are untouched", async () => {
		const run = world({ startFails: true });
		run.service.assign(ORCH);
		run.service.observe();
		const task = run.service.newTask({ title: "移行" });
		const one = raiseShown(run.service, {
			origin: "leader",
			kind: "question",
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answer(one.id, "承認する");
		await tick();
		await tick();
		const key = `orchestrator:step:handler_start_failed:%${String(task.id)}`;
		expect([...run.notices.keys()]).toEqual([key]);
		expect(run.notices.get(key)?.detail).toContain("claude: spawn failed");
		expect(run.notices.get(key)?.retry).toBeDefined();
		// Nothing raised on the task: its answered !1 is kept, closed.
		expect(
			run.service
				.taskWire(run.service.task(task.id)!)
				.escalations.filter((esc) => esc.state === "open"),
		).toEqual([]);
		// The same again: the one notice.
		run.service.events.dispatch({
			type: "custom.retry",
			text: `%${String(task.id)}`,
		});
		run.service.events.dispatch({
			type: "person.new_request",
			task: { id: task.id, title: "移行" },
			text: "もう一度",
		} as OrchestratorEvent);
		await tick();
		await tick();
		// The person's words on the task fail the same way: the one notice
		// for the task (the custom check, about no task, is its own).
		expect(
			[...run.notices.keys()].filter((one) =>
				one.endsWith(`:%${String(task.id)}`),
			),
		).toEqual([key]);
	});

	it("sends init to the orchestrator, and forks an answer instead of sending it", async () => {
		const run = world();
		run.service.assign(ORCH);
		run.service.observe();
		expect(run.sent.join("\n")).toContain("[devhub.init]");
		run.sent.length = 0;
		const task = run.service.newTask({ title: "移行" });
		const one = raiseShown(run.service, {
			origin: "leader",
			kind: "question",
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answer(one.id, "承認する");
		await tick();
		// The router is told the answer as a record, in one message: the
		// escalation's summary (no screener here: its own title and body,
		// said so), then the master's words as written.
		expect(run.sent).toEqual([
			expect.stringContaining(
				`!${String(one.id)} (%${String(task.id)}) にマスターが答えました。答えは別のリーダーの番が受けて動きます`,
			),
		]);
		expect(run.sent[0]).toMatch(
			new RegExp(
				`${LEADER_WORDS_HEAD}\n!${String(one.id)} 「承認する」\n\n`,
				"u",
			),
		);
		// Last, what the main leader does with the answer (#321).
		expect(withoutMemory(run.sent[0]!).endsWith(answeredNext(one.id))).toBe(
			true,
		);
		expect(run.sent[0]).toContain("■ エスカレーションの題と本文\n");
		expect(run.sent[0]).toContain("「本番DB」");
		expect(run.started).toHaveLength(1);
		expect(run.started[0]!.label).toBe(`!${String(one.id)} の対応`);
		expect(
			run.started[0]!.text.startsWith(`!${String(one.id)} 「承認する」`),
		).toBe(true);
		expect(run.service.isFork("fork-1")).toBe(true);
		// Its turn: working, then idle — its summary reaches the router not.
		run.sent.length = 0;
		run.agents[1] = { ...run.agents[1]!, status: "working" };
		run.service.observe();
		run.agents[1] = { ...run.agents[1]!, status: "idle" };
		run.service.observe();
		await tick();
		expect(run.sent.join("\n")).not.toContain("task の担当に渡した");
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
			presentation: "gui",
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const one = raiseShown(run.service, {
			origin: "leader",
			kind: "question",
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
			expect(() => run.service.bindTask(other.id, [leader], "primary")).toThrow(
				/はリーダー \(リーダーかその fork\) で、タスクのエージェントにはなりません/u,
			);
			expect(run.service.task(other.id)?.agents).toEqual([]);
		}
	});

	it("shows an answered task 確認中 while its fork handles the answer, and moves it the instant the fork ends with nothing moving", async () => {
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
			presentation: "gui",
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const one = raiseShown(run.service, {
			origin: "leader",
			kind: "question",
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
			agentId: WORKER,
		});
		const nagged = () =>
			run.sent.some((text) => text.includes("作業が止まっています"));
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
		expect(nagged()).toBe(false);
		// 確認中 from the handler's delivery: the answered question is gone.
		expect(state()).toBe("checking");
		expect(run.service.board().filter((esc) => esc.state === "open")).toEqual(
			[],
		);
		// It ended and nothing moves the task: the loop nags its member at
		// once — no grace, never left 放置.
		run.agents[fork] = { ...run.agents[fork]!, status: "idle" };
		run.service.observe();
		await tick();
		run.service.observe();
		expect(nagged()).toBe(true);
		expect(state()).not.toBe("neglected");
	});

	it("gives the person's answer to a leader turn even while the task's member works: 処理中 outranks 確認中", async () => {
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
			presentation: "gui",
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.service.observe();
		// The nag at its bind taken: shown while the member is stopped and
		// nothing is on its way to it (none is shown while it runs).
		await tick();
		const one = raiseShown(run.service, {
			origin: "leader",
			kind: "question",
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
			agentId: WORKER,
		});
		await run.service.answer(one.id, "承認する");
		await tick();
		// The member set to work meanwhile.
		const working = run.agents.findIndex((agent) => agent.id === WORKER);
		run.agents[working] = { ...run.agents[working]!, status: "working" };
		run.service.observe();
		// The leader may need to stop or redirect the member: it goes now.
		expect(run.started).toHaveLength(1);
		expect(run.service.taskStates().get(task.id)?.kind).toBe("processing");
		const at = run.agents.findIndex((agent) => agent.id === WORKER);
		run.agents[at] = { ...run.agents[at]!, status: "idle" };
		run.service.observe();
		await tick();
		// The member's turn over: the leader's turn on it still runs (確認中).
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
		const one = raiseShown(run.service, {
			origin: "leader",
			kind: "question",
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answer(one.id, "承認する");
		await tick();
		expect(run.started).toEqual([]);
		// The main leader carries the answer: it gets it there, once — no
		// copy besides (statiolake/project-items#314); after the words, as
		// DevHub's, what it does with them (#321).
		expect(run.sent.map(withoutMemory)).toEqual([
			`!${String(one.id)} 「承認する」\n${answerAbout({ id: task.id, title: "移行" }, one.id, "本番DB")}`,
			answeredNext(one.id),
		]);
	});
	describe("external gate checks", () => {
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
			await tick();
			const at = run.started.findIndex((one) =>
				one.label.includes("gate.check"),
			);
			expect(at).toBeGreaterThanOrEqual(0);
			const id = `fork-${String(at + 1)}`;
			run.service.waitGate(gate.id, "Slack: まだ返事なし");
			await run.turn(id);
			expect(
				run.to.filter(([agent, text]) => agent === id && text.includes("追跡")),
			).toEqual([]);
		});
	});
	it("says the start's own words (--prompt) as its init: a router turn of the pool like any init, ahead of what waits", async () => {
		const run = world();
		run.service.assign(ORCH, "はじめに README を読んで");
		await tick();
		expect(run.to).toEqual([
			[ORCH, expect.stringMatching(/^はじめに README を読んで/u)],
		]);
		expect(run.service.forkList()).toMatchObject([
			{ label: "[devhub.init] の対応", state: "working", agentId: ORCH },
		]);
		expect(
			run.service.eventLog(10).filter((one) => one.type === "devhub.init"),
		).toHaveLength(1);
		// Its turn over: off the list.
		await run.turn(ORCH);
		expect(run.service.forkList()).toEqual([]);
	});

	describe("an escalation's cause, recorded by DevHub", () => {
		const ask = (
			run: ReturnType<typeof world>,
			task: number,
			raisedBy?: string,
		) =>
			run.service.raise({
				origin: "leader",
				kind: "question",
				recommendation: { text: "承認する", reversible: true },
				taskId: task,
				title: "本番DB",
				markdown: BODY,
				...(raisedBy === undefined ? {} : { raisedBy }),
			});

		it("records the delivery the fork that raised it was handling", async () => {
			const run = world();
			run.service.assign(ORCH);
			const task = run.service.newTask({ title: "移行" });
			run.service.events.dispatch({
				type: "person.new_request",
				task,
				text: "移行を進めて",
			});
			await tick();
			// Its delivery's key: the router's own init turn took the first.
			expect(ask(run, task.id, "fork-1").cause).toMatchObject({
				kinds: ["person.new_request"],
				fork: "fork-2",
			});
		});

		it('records what the router was last sent when the router raises it, else its conversation; none when nothing is known (never "unknown")', async () => {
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
			const cause = ask(run, other.id, ORCH).cause!;
			expect(cause.words.startsWith("リーダー: ")).toBe(true);
			expect(cause.fork).toBeUndefined();
			const third = run.service.newTask({ title: "三つ目" });
			expect(ask(run, third.id, "someone-else").cause).toBeUndefined();
		});

		it("binds the router's to the turn it is in: once the turn on a delivery ended, a call after it is its conversation's, not that stale delivery's (the sim's F9a)", () => {
			const run = world({ forkDeliveries: false, invariant: true });
			run.service.assign(ORCH);
			run.service.observe();
			const task = run.service.newTask({ title: "別件" });
			run.clock.now += 61_000;
			run.service.observe();
			const router = run.agents.find((one) => one.id === ORCH)!;
			const status = (to: string) => {
				(router as { status: string }).status = to;
				run.clock.now += 1_000;
				run.service.observe();
			};
			// Within its turn on what it was sent: that delivery is the cause.
			status("working");
			expect(ask(run, task.id, ORCH).cause!.words).toMatch(/^リーダー: /u);
			// The turn ends; the router acts again on its own (the person's
			// words in its conversation): the delivery is not the cause.
			status("idle");
			status("working");
			const later = run.service.newTask({ title: "後で" });
			expect(ask(run, later.id, ORCH).cause).toEqual({
				kinds: ["router"],
				words: "リーダー (マスターとの会話)",
			});
		});
	});
});

describe("forks of one conversation started together", () => {
	/** The agents as the forks started so far stand, each `status`, the first's cache as `first` says. */
	const agents = (
		run: ReturnType<typeof pool>,
		first: Partial<ForkAgentNow>,
	): ForkAgentNow[] =>
		run.started.map((one, index) => ({
			id: one.id,
			status: "working",
			...(index === 0 ? first : {}),
		}));

	it("start one first, and the rest once its first response wrote the prompt cache", async () => {
		const run = pool();
		for (let n = 1; n <= FORK_CAP; n++)
			run.forks.offer(ORCH, delivery(needs(n)));
		await tick();
		expect(run.started.map((one) => one.label)).toEqual([
			"%1 [task.notice] の対応",
		]);
		expect(
			run.forks
				.list()
				.filter((one) => one.state === "queued")
				.map((one) => one.held),
		).toEqual([
			expect.stringMatching(/writing its prompt cache/u),
			expect.stringMatching(/writing its prompt cache/u),
		]);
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
		expect(run.started.map((one) => one.label)).toEqual([
			"%1 [task.notice] の対応",
			"%2 [task.notice] の対応",
			"%3 [task.notice] の対応",
		]);
		expect(run.forkFailures).toEqual([]);
	});

	it("start the rest when the first fails before its first response, its failure said as ever", async () => {
		const run = pool();
		for (let n = 1; n <= FORK_CAP; n++)
			run.forks.offer(ORCH, delivery(needs(n)));
		await tick();
		expect(run.started).toHaveLength(1);
		run.forks.observe(agents(run, { status: "error" }));
		await tick();
		expect(run.forkFailures).toEqual(["its agent failed"]);
		expect(run.started.map((one) => one.label).slice(1)).toEqual([
			"%2 [task.notice] の対応",
		]);
	});

	it("start the rest when the first could not start: the router has its delivery at once", async () => {
		const run = pool({ startHeld: true });
		for (let n = 1; n <= 2; n++) run.forks.offer(ORCH, delivery(needs(n)));
		await tick();
		expect(run.heldStarts).toHaveLength(1);
		run.heldStarts[0]!.reject(new Error("the launch failed"));
		await tick();
		expect(run.forkFailures).toEqual(["it could not start: the launch failed"]);
		expect(run.routed).toHaveLength(1);
		expect(run.heldStarts).toHaveLength(2);
	});

	it("hold nothing of a fresh session's: a gate check reads no cache of the router's", async () => {
		const run = pool();
		(
			run.forks as unknown as {
				ports: {
					purposeFor?: ForkPorts["purposeFor"];
				};
			}
		).ports.purposeFor = (events) =>
			events.some((one) => one.type === "task.notice" && one.task.id === 2)
				? "gate_checker"
				: undefined;
		run.forks.offer(ORCH, delivery(needs(1)));
		run.forks.offer(ORCH, delivery(needs(2)));
		run.forks.offer(ORCH, delivery(needs(3)));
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
		run.forks.offer(ORCH, delivery(needs(1)));
		run.forks.offer(ORCH, delivery(answered(3, 2, "はい")));
		run.forks.offer(ORCH, delivery(needs(4)));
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
		run.forks.observe([{ id: ORCH, status: "working" }]);
		await tick();
		expect(run.started).toEqual([]);
		run.state.session = true;
		run.forks.observe([{ id: ORCH, status: "idle" }]);
		await tick();
		// One first; the rest once its first response wrote the cache.
		expect(run.started.map((one) => one.label)).toHaveLength(1);
		await run.responded();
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
		expect(run.routed).toEqual(Array(SESSION_INIT_TRIES).fill("init"));
		run.forks.observe([{ id: ORCH, status: "working" }]);
		run.forks.observe([{ id: ORCH, status: "idle" }]);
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
		run.forks.offer(ORCH, delivery(needs(1)));
		await tick();
		// Held for the init turn: never tried, so never refused.
		expect(run.inits).toEqual([]);
		expect(run.started).toEqual([]);
		// Its init queued, then its turn over, too short to be seen working.
		run.forks.observe([{ id: ORCH, status: "idle", sending: true }]);
		run.state.session = true;
		run.forks.observe([{ id: ORCH, status: "idle" }]);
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
		let take: ((taken: { written: number }) => void) | undefined;
		const run = pool({
			sessionless: true,
			routerSend: () =>
				new Promise((resolve) => {
					take = resolve;
				}),
		});
		run.forks.offer(ORCH, delivery(needs(1)));
		await tick();
		expect(run.inits).toEqual([ORCH]);
		// Idle before its CLI took the init: the turn is not over.
		run.forks.observe([{ id: ORCH, status: "idle" }]);
		await tick();
		expect(run.inits).toEqual([ORCH]);
		expect(run.started).toEqual([]);
		// Taken and read back: over, the session made, the fork goes.
		run.state.session = true;
		take!({ written: 1 });
		await tick();
		run.forks.observe([{ id: ORCH, status: "idle", written: 1 }]);
		await tick();
		expect(run.started).toHaveLength(1);
		expect(run.inits).toEqual([ORCH]);
	});

	it("what waited for a router that went is the next router's: started once its init turn ends, never held for the gone one (F23)", async () => {
		const NEXT = "orch-next";
		const run = pool({ sessionless: true });
		run.forks.offer(ORCH, delivery(needs(1)));
		await tick();
		expect(run.inits).toEqual([ORCH]);
		// The router ends without a release; another is started, its init
		// first.
		run.forks.offer(NEXT, INIT);
		run.forks.retarget(NEXT);
		await tick();
		expect(run.inits).toEqual([ORCH]);
		run.forks.observe([{ id: NEXT, status: "working" }]);
		run.state.session = true;
		run.forks.observe([{ id: NEXT, status: "idle" }]);
		await tick();
		expect(run.started.map((one) => one.label)).toHaveLength(1);
		expect(run.forks.list().filter((one) => one.state === "queued")).toEqual(
			[],
		);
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
		// Nothing waits: the router's init turn runs on.
		expect(run.forks.list()).toMatchObject([
			{ label: "[devhub.init] の対応", state: "working" },
		]);
		expect(run.forks.dropWaiting("fork-99")).toBe("unknown");
	});
});

describe("the service at launch: the router has no session to fork yet", () => {
	it("the person's words while off: init goes to the router at once (what needs its session runs in off too), and the fork once that turn made a session", async () => {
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
					presentation: "gui",
				},
			],
			gateRule: () => false,
			settings: () => ({
				...DEFAULT_ORCHESTRATOR,
				event_prompt: "/make-progress {EVENT}",
			}),
			startProblem: () => undefined,
			deliver: (_agent, text) => {
				sent.push(text);
				return {};
			},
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
				finished: () => Promise.resolve({ over: true, text: "済み" }),
				close: () => undefined,
			},
			mode: "off",
		});
		const task = service.newTask({ title: "移行" });
		const one = raiseShown(service, {
			origin: "leader",
			kind: "question",
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown:
				"## 決めてほしいこと\nどうするか\n\n## マスターに聞く理由\n本番の挙動が変わり、取り消せない",
		});
		// The person answers while off: their words go at once — to a fork,
		// which has no session to fork: held, not failed, not dropped. The
		// router is told of it (one record: the escalation — no screener
		// here, its own title and body — then the words), and its init goes
		// now, off or not: a turn of the pool, its skill invoked.
		await service.answer(one.id, "承認する");
		await tick();
		expect(started).toEqual([]);
		expect(sent).toEqual([
			expect.stringMatching(
				new RegExp(
					`^!${String(one.id)} \\(%${String(task.id)}\\) にマスターが答えました。[\\s\\S]*\\n!${String(one.id)} 「承認する」\\n\\n`,
					"u",
				),
			),
			expect.stringMatching(/^\/make-progress \[devhub\.init\]/u),
		]);
		// The copy ends with what the main leader does with the answer (#321).
		expect(withoutMemory(sent[0]!).endsWith(answeredNext(one.id))).toBe(true);
		expect(service.forkList().map((fork) => fork.state)).toEqual([
			"queued",
			"working",
		]);
		// Its turn on init ends with a session: what waited is forked.
		router.status = "working";
		service.observe();
		router.session = true;
		router.status = "idle";
		service.observe();
		await tick();
		expect(started).toEqual(["!1 の対応"]);
		// Turning on says no second init.
		service.setMode("full");
		await tick();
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
		expect(run.forks.leaderTurnIds()).toEqual(["fork-1"]);
		expect(run.forks.endStalled("fork-1")).toBe(true);
		await tick();
		expect(run.closed).toEqual(["fork-1"]);
		expect(run.forks.leaderTurnIds()).toEqual(["fork-2"]);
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
		expect(run.forks.offer(ORCH, delivery(needs(7)))).toBe("fork");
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
			summaryLine("!12", undefined),
		];
		for (const text of texts) {
			expect(text).not.toMatch(/fork|ルーター|処理役|オーケストレーター/u);
		}
	});
});

describe("the person's pictures in a delivery (docs/orchestrator.md, 「Pictures with the person's words」)", () => {
	const withPictures = (
		id: number,
		task: number,
		pictures: readonly string[],
	): OrchestratorEvent => ({
		type: "person.answered",
		task: { id: task },
		escalationId: id,
		title: "q",
		agents: [],
		answers: [{ text: "これを見て", pictures }],
	});

	it("go with the fork's first message as its image blocks", async () => {
		const run = pool();
		run.forks.offer(ORCH, delivery(withPictures(3, 1, ["/k/answer-1.png"])));
		await run.responded();
		expect(run.started).toHaveLength(1);
		expect(run.started[0]!.pictures).toEqual(["/k/answer-1.png"]);
		// A delivery that carries none starts with none.
		run.forks.offer(ORCH, delivery(answered(4, 2, "はい")));
		await tick();
		expect(run.started[1]!.pictures).toEqual([]);
	});

	it("go to the router with the delivery when the fork could not start", async () => {
		const run = pool({ startFails: true });
		const one = delivery(withPictures(5, 1, ["/k/a.png", "/k/b.png"]));
		run.forks.offer(ORCH, one);
		await tick();
		expect(run.routed).toEqual(one.texts);
		expect(run.routedPictures).toEqual([["/k/a.png", "/k/b.png"]]);
	});
});

// statiolake/project-items#183: the master reads the board, not a fork's
// last words — a remark or a question it ends with was read by no one.
describe("a fork's last words, read for the master", () => {
	const NOTE_HEAD =
		"システム: この番の最後に書いた次の言葉は、マスターに届いていません";

	it("tells a fork whose words are for the master once, keeps it open for its reply, then closes it with both", async () => {
		const read: string[] = [];
		const run = pool({
			readWords: (text) => {
				read.push(text);
				return Promise.resolve("master");
			},
		});
		run.forks.offer(ORCH, delivery(answered(12, 7, "はい")));
		await tick();
		run.asked.set("fork-1", "m1");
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
		run.forks.observe([{ id: "fork-1", status: "idle" }]);
		await tick();
		expect(run.closed).toEqual([]);
		// Its reply to the note: never read again, closed with both words.
		run.asked.set("fork-1", "m2");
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
		run.forks.offer(ORCH, delivery(answered(12, 7, "はい")));
		await tick();
		await run.finish("fork-1", "!12 を代理回答した");
		expect(run.closed).toEqual(["fork-1"]);
		expect(run.routed).toEqual([]);
	});

	it("closes a fork whose words could not be checked, and raises them as a trouble", async () => {
		const run = pool({
			readWords: () =>
				Promise.reject(
					new WordsUnread(
						"no_profile",
						"quick_text に使えるプロファイルがない",
					),
				),
		});
		run.forks.offer(ORCH, delivery(answered(12, 7, "はい")));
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
			routerSend: () => Promise.resolve(false),
		});
		run.forks.offer(ORCH, delivery(answered(12, 7, "はい")));
		await tick();
		run.asked.set("fork-1", "m1");
		await run.finish("fork-1", "マスターへ: 確認してください");
		run.forks.observe([{ id: "fork-1", status: "idle" }]);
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
		run.forks.offer(ORCH, delivery(answered(12, 7, "はい")));
		await tick();
		await run.finish("fork-1", "   ");
		expect(run.closed).toEqual(["fork-1"]);
		expect(read).toEqual([]);
	});
});
