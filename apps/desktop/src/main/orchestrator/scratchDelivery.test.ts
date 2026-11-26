/*
 * `[orchestrator] delivery = "scratch"` and the purposes (`[orchestrator.purposes]`):
 * each delivery a fresh session that searches the decision log, beside any
 * other on the same subject, on the purpose DevHub fixes for its kinds.
 */
import { describe, expect, it } from "vitest";
import {
	DEFAULT_ORCHESTRATOR,
	deliveryPurpose,
	pickPurposeProfile,
} from "../../model/orchestratorSettings.js";
import { DecisionLog } from "./decisions.js";
import { type OrchestratorEvent } from "./events.js";
import {
	ForkPool,
	deliveryArgs,
	forksSession,
	type ForkDelivery,
	type ForkPorts,
	PurposesExhausted,
} from "./forks.js";
import { OrchestratorService } from "./orchestratorService.js";
import { TaskStore } from "./taskStore.js";

const ORCH = "orch-0000";
const SESSION = "11111111-2222-4333-8444-555555555555";

function stalled(task: number): OrchestratorEvent {
	return {
		type: "task.needs_handling",
		subject: { kind: "task", task: { id: task, title: `t${String(task)}` } },
		breach: { clause: "needs_handling" },
	};
}

const gateCheck: OrchestratorEvent = {
	type: "gate.check",
	subject: { kind: "plan", node: "g1", key: "gate 1" },
	breach: { clause: "check" },
} as unknown as OrchestratorEvent;

const planReview: OrchestratorEvent = {
	type: "timer.review_plan",
} as unknown as OrchestratorEvent;

function delivery(...events: OrchestratorEvent[]): ForkDelivery {
	return { texts: events.map((one) => `[${one.type}]`), events };
}

type Started = Parameters<ForkPorts["start"]>[0];

function pool(options: {
	scratch: boolean;
	purposes?: boolean;
	forkable?: (purpose: string) => boolean;
	start?: (request: Started) => Promise<string>;
	timers?: (() => void)[];
	exhausted?: (failure: PurposesExhausted) => void;
}) {
	const started: Started[] = [];
	const ports: ForkPorts = {
		enabled: () => true,
		problem: () => undefined,
		busy: () => false,
		scratch: () => options.scratch,
		...(options.purposes === false
			? {}
			: {
					purposeFor: (events: readonly OrchestratorEvent[]) =>
						deliveryPurpose(events.map((event) => event.type)),
				}),
		...(options.forkable === undefined ? {} : { forkable: options.forkable }),
		...(options.timers === undefined
			? {}
			: {
					setTimer: (_ms: number, run: () => void) => {
						options.timers!.push(run);
						return { cancel: () => undefined };
					},
				}),
		...(options.exhausted === undefined
			? {}
			: { exhausted: (_events, failure) => options.exhausted!(failure) }),
		start: (request) => {
			started.push(request);
			return (
				options.start?.(request) ??
				Promise.resolve(`agent-${String(started.length)}`)
			);
		},
		finished: () => Promise.resolve("決めた"),
		close: () => undefined,
		deliver: () => undefined,
	};
	return { forks: new ForkPool(ports), started };
}

describe("a scratch delivery", () => {
	it("starts a fresh session, never --fork-session, told to search the decision log first", () => {
		const { forks, started } = pool({ scratch: true });
		forks.offer(ORCH, delivery(stalled(4)));
		expect(started).toHaveLength(1);
		expect(started[0]!.scratch).toBe(true);
		expect(started[0]!.text).toMatch(/まず過去の決定を検索する/u);
		expect(started[0]!.text).toContain("devhub --tell decisions search");
		expect(started[0]!.text).toMatch(
			/人の開いているエスカレーションも代わりに答える.*--kind person.correction|--kind person.correction.*代わりに答える/su,
		);
		// The arguments a scratch session starts with resume nothing.
		expect(deliveryArgs(undefined, undefined)).toEqual([]);
		expect(forksSession(deliveryArgs(undefined, "low"))).toBe(false);
		expect(forksSession(deliveryArgs(SESSION, undefined))).toBe(true);
	});

	it("runs beside another on the same task, where forks go one at a time", () => {
		const scratch = pool({ scratch: true });
		scratch.forks.offer(ORCH, delivery(stalled(4)));
		scratch.forks.offer(ORCH, delivery(stalled(4)));
		expect(scratch.started).toHaveLength(2);
		const fork = pool({ scratch: false });
		fork.forks.offer(ORCH, delivery(stalled(4)));
		fork.forks.offer(ORCH, delivery(stalled(4)));
		expect(fork.started).toHaveLength(1);
		expect(fork.started[0]!.scratch).toBeUndefined();
	});
});

describe("the purposes a delivery runs on", () => {
	it("starts a gate check alone on gate_checker and everything else on handler, fork and scratch alike", () => {
		for (const scratch of [false, true]) {
			const { forks, started } = pool({ scratch });
			forks.offer(ORCH, delivery(gateCheck));
			forks.offer(ORCH, delivery(planReview));
			forks.offer(ORCH, delivery(stalled(9)));
			expect(started.map((one) => one.purpose)).toEqual([
				"gate_checker",
				"handler",
				"handler",
			]);
		}
	});

	it("starts a delivery whose purpose cannot fork (a Codex profile) as a fresh session", () => {
		const { forks, started } = pool({
			scratch: false,
			forkable: (purpose) => purpose !== "gate_checker",
		});
		forks.offer(ORCH, delivery(gateCheck));
		forks.offer(ORCH, delivery(stalled(9)));
		expect(started.map((one) => [one.purpose, one.scratch])).toEqual([
			["gate_checker", true],
			["handler", undefined],
		]);
	});

	it("decides fork or scratch by the profile picked for each delivery, never by a Codex entry elsewhere in the list", () => {
		// The pool asks `forkable` as main answers it: the profile the
		// purpose picks now forks when it is of the router's kind (Claude).
		const kinds: Record<string, string> = {
			"claude-max": "claude",
			"codex-pro": "codex",
		};
		const down = new Set<string>();
		const purposes = { handler: ["claude-max", "codex-pro"] };
		const forkable = (purpose: string) => {
			const pick = pickPurposeProfile(purposes, purpose as "handler", (id) =>
				down.has(id) ? { provider: kinds[id]!, why: "5h 100%" } : undefined,
			);
			return pick.kind !== "profile" || kinds[pick.profile] === "claude";
		};
		const { forks, started } = pool({ scratch: false, forkable });
		// Claude is picked: the Codex entry after it does not make it scratch.
		forks.offer(ORCH, delivery(stalled(1)));
		// Claude at its limit: this delivery alone picks Codex, and is scratch.
		down.add("claude-max");
		forks.offer(ORCH, delivery(stalled(2)));
		// Claude back: forks again.
		down.delete("claude-max");
		forks.offer(ORCH, delivery(stalled(3)));
		expect(started.map((one) => one.scratch)).toEqual([
			undefined,
			true,
			undefined,
		]);
	});

	it("re-decides a queued delivery when it starts, on the profile picked then", () => {
		let codex = false;
		const held: Started[] = [];
		const busy = true;
		const ports: ForkPorts = {
			enabled: () => true,
			problem: () => undefined,
			busy: () => busy,
			scratch: () => false,
			purposeFor: () => "handler",
			forkable: () => !codex,
			start: (request) => {
				held.push(request);
				return Promise.resolve("agent-1");
			},
			finished: () => Promise.resolve("決めた"),
			close: () => undefined,
			deliver: () => undefined,
		};
		const forks = new ForkPool(ports);
		// Offered while Claude is picked: a fork, which waits for the busy
		// router.
		codex = false;
		forks.offer(ORCH, delivery(stalled(6)));
		expect(held).toHaveLength(0);
		// Claude goes to its limit before it starts: the profile picked now
		// is Codex, so it starts as a fresh session, router busy or not.
		codex = true;
		forks.pump();
		expect(held.map((one) => one.scratch)).toEqual([true]);
	});

	it("forks a Codex parent's thread with fork <thread>, a Claude one with --fork-session", () => {
		expect(deliveryArgs(SESSION, "high")).toEqual([
			"--effort",
			"high",
			"--resume",
			SESSION,
			"--fork-session",
		]);
		expect(deliveryArgs(SESSION, "high", "codex")).toEqual(["fork", SESSION]);
		expect(deliveryArgs(undefined, "high", "codex")).toEqual([]);
		expect(forksSession(deliveryArgs(SESSION, undefined, "codex"))).toBe(true);
		expect(forksSession(["resume", SESSION])).toBe(false);
	});

	it("holds a delivery when every profile is exhausted, says so once, and starts it at the reset", async () => {
		const timers: (() => void)[] = [];
		const told: PurposesExhausted[] = [];
		let refuse = true;
		const { forks, started } = pool({
			scratch: true,
			timers,
			exhausted: (failure) => told.push(failure),
			start: () =>
				refuse
					? Promise.reject(
							new PurposesExhausted("all exhausted", 5_000, [
								{
									profile: "sonnet",
									provider: "claude",
									why: "5h 95%",
									until: 5_000,
								},
							]),
						)
					: Promise.resolve("agent-x"),
		});
		forks.offer(ORCH, delivery(stalled(9)));
		await Promise.resolve();
		await Promise.resolve();
		expect(started).toHaveLength(1);
		expect(told).toHaveLength(1);
		expect(told[0]!.skipped[0]!.until).toBe(5_000);
		// Held: a pump before the reset starts nothing.
		forks.pump();
		expect(started).toHaveLength(1);
		refuse = false;
		timers.forEach((run) => {
			run();
		});
		expect(started).toHaveLength(2);
		expect(started[1]!.purpose).toBe("handler");
	});
});

describe("the decision log", () => {
	function service() {
		const decisions = DecisionLog.inMemory();
		let now = Date.parse("2026-11-19T09:00:00Z");
		const svc = new OrchestratorService({
			store: TaskStore.inMemory(),
			decisions,
			agents: () => [],
			settings: () => DEFAULT_ORCHESTRATOR,
			startProblem: () => undefined,
			deliver: () => undefined,
			publish: () => undefined,
			github: () => ({ state: "idle" }),
			now: () => now,
			mode: "full",
		});
		return {
			svc,
			decisions,
			advance: (ms: number) => {
				now += ms;
			},
		};
	}

	it("keeps the person's words, questions and answers, plan changes and done notes", () => {
		const { svc, decisions } = service();
		const task = svc.newTask({ title: "移行" });
		svc.request("ログイン 500 を直して");
		svc.setDeadline(task.id, Date.parse("2026-11-30T09:00:00Z"));
		svc.orderQueue([task.id]);
		svc.events.dispatch({
			type: "human.answered",
			task: { id: task.id },
			escalationId: 3,
			title: "本番に流すか",
			agents: [],
			answers: [{ text: "金曜はやめて月曜に" }],
		});
		svc.completeTask(task.id, "PR をマージ済み");
		expect(decisions.search({ limit: 50 }).map((one) => one.kind)).toEqual([
			"task.done",
			// The done task left the store: its record, whole.
			"task.closed",
			"escalation.answer",
			"plan.order",
			"plan.deadline",
			"person.request",
		]);
		expect(decisions.search({ words: ["月曜"] })[0]!.text).toContain(
			"金曜はやめて月曜に",
		);
	});

	it("searches by words, task, kind and since", () => {
		const log = DecisionLog.inMemory();
		log.append({ kind: "plan.order", text: "API を先に" }, 1_000);
		log.append(
			{
				kind: "escalation.answer",
				task: 2,
				escalation: 5,
				text: "API は v2 で",
			},
			2_000,
		);
		log.append({ kind: "decision", task: 3, text: "UI は後回し" }, 3_000);
		expect(log.search({ words: ["api"] }).map((one) => one.id)).toEqual([2, 1]);
		expect(log.search({ task: 2 }).map((one) => one.id)).toEqual([2]);
		expect(log.search({ kind: "escalation.*" }).map((one) => one.id)).toEqual([
			2,
		]);
		expect(log.search({ since: 2_500 }).map((one) => one.id)).toEqual([3]);
		expect(log.search({ words: ["esc=5"] }).map((one) => one.id)).toEqual([2]);
		expect(log.show(3)?.text).toBe("UI は後回し");
	});
});
