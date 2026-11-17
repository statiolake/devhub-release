import { describe, expect, it } from "vitest";
import { DEFAULT_ORCHESTRATOR } from "../../model/orchestratorSettings.js";
import { guiAgentCli } from "../agent/conversation/hostCommand.js";
import { resumedSession, withSession } from "../agent/conversation/resume.js";
import type { OrchestratorEvent } from "./events.js";
import {
	FAILED_HOLD_MS,
	FORK_CAP,
	ForkPool,
	forkActivity,
	ROUTER_FLAG,
	SUMMARY_BATCH,
	forkArgs,
	forkMessage,
	forkSubject,
	forksSession,
	routerSummaryMessage,
	summaryLine,
	type ForkAgentNow,
	type ForkDelivery,
	type ForkPorts,
} from "./forks.js";
import { TaskStore } from "./taskStore.js";
import { OrchestratorService, type LiveAgent } from "./orchestratorService.js";

const ORCH = "orch-0000";
const SESSION = "11111111-2222-4333-8444-555555555555";
const tick = async () => {
	for (let at = 0; at < 5; at++)
		await new Promise((done) => setTimeout(done, 0));
};

function answered(id: number, task: number, text: string): OrchestratorEvent {
	return {
		type: "escalation_answered",
		task: { id: task },
		escalationId: id,
		title: "q",
		agents: [],
		answers: [{ text }],
	};
}

function needs(task: number): OrchestratorEvent {
	return {
		type: "needs_action",
		subject: { kind: "task", task: { id: task, title: `t${String(task)}` } },
		clause: "idle",
	} as unknown as OrchestratorEvent;
}

function delivery(...events: OrchestratorEvent[]): ForkDelivery {
	return { texts: events.map((one) => JSON.stringify(one)), events };
}

/** A pool on fake ports: forks start at once, each a fake agent. */
function pool(
	options: { enabled?: boolean; problem?: string; startFails?: boolean } = {},
) {
	const started: { id: string; label: string; text: string }[] = [];
	const closed: string[] = [];
	const routed: string[] = [];
	const summaries = new Map<string, string | undefined>();
	const timers: { ms: number; run: () => void; live: boolean }[] = [];
	const state = { busy: false, enabled: options.enabled ?? true };
	const ports: ForkPorts = {
		enabled: () => state.enabled,
		problem: () => options.problem,
		busy: () => state.busy,
		start: (request) => {
			if (options.startFails === true)
				return Promise.reject(new Error("no session yet"));
			const id = `fork-${String(started.length + 1)}`;
			started.push({ id, label: request.label, text: request.text });
			return Promise.resolve(id);
		},
		finished: (id) => Promise.resolve(summaries.get(id)),
		close: (id) => closed.push(id),
		deliver: (_agent, text) => routed.push(text),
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
	return { forks, started, closed, routed, timers, state, finish };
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
			key: "esc=12",
			label: "esc=12 の対応",
		});
		expect(forkSubject([needs(3)]).label).toBe("task=3 [needs_action] の対応");
		expect(forkSubject([needs(3), needs(4)]).label).toBe("イベント 2 件の対応");
	});

	it("put the person's words first, then DevHub's note and the pending summaries", async () => {
		const text = forkMessage(
			{ texts: ["esc=12 「承認する」"], events: [answered(12, 7, "承認する")] },
			ORCH,
			["[fork] esc=11: 担当に渡した"],
		);
		expect(text.startsWith("esc=12 「承認する」\n\n— DevHub より:")).toBe(true);
		expect(text).toContain(
			`--meta parent= はメインのオーケストレーター ${ORCH}`,
		);
		expect(text).toContain(ROUTER_FLAG);
		expect(text.endsWith("[fork] esc=11: 担当に渡した")).toBe(true);
	});

	it("flatten and cut a summary", async () => {
		expect(summaryLine("esc=12", "決めた\n\n渡した")).toBe(
			"[fork] esc=12: 決めた / 渡した",
		);
		expect(summaryLine("esc=12", undefined)).toBe("[fork] esc=12: (要約なし)");
		expect(summaryLine("k", "x".repeat(2000)).length).toBeLessThan(620);
		expect(routerSummaryMessage(["[fork] a: b"])).toMatch(/了解/u);
	});
});

describe("the pool", () => {
	it("forks each delivery, closes the row when its turn ends, and keeps the summary for the next fork", async () => {
		const run = pool();
		expect(run.forks.offer(ORCH, delivery(answered(12, 7, "はい")))).toBe(true);
		await tick();
		expect(run.started.map((one) => one.label)).toEqual(["esc=12 の対応"]);
		expect(run.routed).toEqual([]);
		await run.finish("fork-1", "task=7 の担当に承認を渡した");
		expect(run.closed).toEqual(["fork-1"]);
		expect(run.forks.pending).toEqual([
			"[fork] esc=12: task=7 の担当に承認を渡した",
		]);
		// Not the router yet: the next fork carries it.
		expect(run.routed).toEqual([]);
		run.forks.offer(ORCH, delivery(answered(13, 8, "いいえ")));
		await tick();
		expect(run.started[1]!.text).toContain(
			"[fork] esc=12: task=7 の担当に承認を渡した",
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
		expect(run.forks.pending).toEqual(["[fork] esc=51: 渡した"]);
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
		expect(run.routed[0]).toContain("[fork] esc=1: 渡した");
		run.forks.observe([{ id: ORCH, status: "working" }]);
		expect(run.routed).toHaveLength(1);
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
			"esc=1 の対応",
			"task=8 [needs_action] の対応",
		]);
		await run.finish("fork-1", "ok");
		expect(run.started.map((one) => one.label).at(-1)).toBe(
			"task=7 [needs_action] の対応",
		);
	});

	it("waits for the router's turn to end before forking its session", async () => {
		const run = pool();
		run.state.busy = true;
		run.forks.offer(ORCH, delivery(answered(1, 7, "はい")));
		await tick();
		expect(run.started).toHaveLength(0);
		run.state.busy = false;
		run.forks.observe([]);
		await tick();
		expect(run.started).toHaveLength(1);
	});

	it("falls back to the router: setting off, a problem, init, a failed start, a fork gone", async () => {
		const off = pool({ enabled: false });
		expect(off.forks.offer(ORCH, delivery(answered(1, 1, "x")))).toBe(false);
		const codex = pool({ problem: "a codex orchestrator has no session" });
		expect(codex.forks.offer(ORCH, delivery(answered(1, 1, "x")))).toBe(false);
		const init = pool();
		expect(init.forks.offer(ORCH, delivery({ type: "init" }))).toBe(false);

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
		expect(gone.forks.list()[0]).toMatchObject({
			state: "failed",
			routed: true,
		});
		expect(gone.forks.routeFailed("fork-1")).toBe(false);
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
			["fork-1", "Bash: devhub --tell status task=7"],
		]);
		const started: string[] = [];
		const forks = new ForkPool({
			enabled: () => true,
			problem: () => undefined,
			busy: () => false,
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
			label: "esc=1 の対応",
			state: "working",
			tasks: [1],
			queuedAt: 1_000,
			startedAt: 1_000,
			activity: "Bash: devhub --tell status task=7",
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
		expect(forks.list()[0]).toMatchObject({
			key: "fork-1",
			state: "done",
			endedAt: 9_000,
			summary: "[fork] esc=1: 渡した",
		});
		expect(forks.list()[0]!.agentId).toBeUndefined();
		// The one that waited for a slot starts in the freed one, in its place.
		expect(forks.list().map((one) => one.key)).toEqual(
			Array.from({ length: FORK_CAP + 1 }, (_, at) => `fork-${String(at + 1)}`),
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
			forkActivity([tool("succeeded"), said("確かめた\n\ntask=7 に渡す")]),
		).toBe("task=7 に渡す");
		expect(forkActivity([said("x".repeat(200))])!.length).toBe(80);
		expect(forkActivity([])).toBeUndefined();
	});
});

describe("the service with forks", () => {
	function world(options: { forkDeliveries?: boolean } = {}) {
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
			settings: () => ({
				...DEFAULT_ORCHESTRATOR,
				event_prompt: "{EVENT}",
				delivery_interval: "10s",
				fork_deliveries: options.forkDeliveries ?? true,
			}),
			startProblem: () => undefined,
			deliver: (_agent, text) => sent.push(text),
			busy: () => false,
			publish: () => undefined,
			forks: {
				problem: () => undefined,
				start: (request) => {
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
			mode: "full",
		});
		return { service, sent, started, agents };
	}

	const BODY =
		"## 決めてほしいこと\nどうするか\n\n## 人に聞く理由\n本番の挙動が変わり、取り消せない";

	it("sends init to the orchestrator, and forks an answer instead of sending it", async () => {
		const run = world();
		run.service.assign(ORCH);
		run.service.observe();
		expect(run.sent.join("\n")).toContain("[init]");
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
		expect(run.sent).toEqual([]);
		expect(run.started).toHaveLength(1);
		expect(run.started[0]!.label).toBe(`esc=${String(one.id)} の対応`);
		expect(
			run.started[0]!.text.startsWith(`esc=${String(one.id)} 「承認する」`),
		).toBe(true);
		expect(run.service.isFork("fork-1")).toBe(true);
		// Its turn: working, then idle — the summary is kept for the router.
		run.agents[1] = { ...run.agents[1]!, status: "working" };
		run.service.observe();
		run.agents[1] = { ...run.agents[1]!, status: "idle" };
		run.service.observe();
		await tick();
		expect(run.service.forks().pending).toEqual([
			`[fork] esc=${String(one.id)}: task の担当に渡した`,
		]);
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
		expect(run.sent).toEqual([`esc=${String(one.id)} 「承認する」`]);
	});
});
