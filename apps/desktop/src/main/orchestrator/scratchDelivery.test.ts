/*
 * `[orchestrator] delivery = "scratch"` and `[orchestrator.delivery_models]`:
 * each delivery a fresh session that searches the decision log, beside any
 * other on the same subject, on the model its kinds map to.
 */
import { describe, expect, it } from "vitest";
import {
	DEFAULT_ORCHESTRATOR,
	deliveryKindMatches,
	deliveryKindProblem,
	deliveryModelFor,
	orchestratorProblem,
} from "../../model/orchestratorSettings.js";
import { CONFIG_SCHEMA_VERSION, interpretConfig } from "../../model/config.js";
import { DecisionLog } from "./decisions.js";
import { EVENT_TYPES, type OrchestratorEvent } from "./events.js";
import { DELIVERY_KINDS } from "../../model/orchestratorSettings.js";
import {
	ForkPool,
	deliveryArgs,
	forksSession,
	type ForkDelivery,
	type ForkPorts,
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
	models?: Record<string, { model: string; effort?: string }>;
}) {
	const started: Started[] = [];
	const ports: ForkPorts = {
		enabled: () => true,
		problem: () => undefined,
		busy: () => false,
		scratch: () => options.scratch,
		modelFor: (events) =>
			deliveryModelFor(
				options.models ?? {},
				events.map((event) => event.type),
			),
		start: (request) => {
			started.push(request);
			return Promise.resolve(`agent-${String(started.length)}`);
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
			/人のエスカレーションに人の代わりに答えない/u,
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

describe("[orchestrator.delivery_models]", () => {
	const models = {
		"gate.*": { model: "haiku" },
		"timer.review_plan": { model: "opus", effort: "low" },
		"task.needs_handling": { model: "sonnet" },
	};

	it("starts a mapped kind on its model, fork and scratch alike, and the rest on the orchestrator's", () => {
		for (const scratch of [false, true]) {
			const { forks, started } = pool({ scratch, models });
			forks.offer(ORCH, delivery(gateCheck));
			forks.offer(ORCH, delivery(planReview));
			forks.offer(ORCH, delivery(stalled(9)));
			expect(started.map((one) => [one.model, one.effort])).toEqual([
				["haiku", undefined],
				["opus", "low"],
				["sonnet", undefined],
			]);
			const unmapped = pool({ scratch, models: {} });
			unmapped.forks.offer(ORCH, delivery(stalled(9)));
			expect(unmapped.started[0]!.model).toBeUndefined();
		}
	});

	it("gives a batch of kinds the most capable model among them", () => {
		expect(
			deliveryModelFor(models, ["gate.check", "task.needs_handling"])?.model,
		).toBe("sonnet");
		expect(
			deliveryModelFor(models, [
				"gate.check",
				"timer.review_plan",
				"task.needs_handling",
			])?.model,
		).toBe("opus");
		expect(deliveryModelFor(models, ["agent.untasked"])).toBeUndefined();
	});

	it("matches kinds exactly or by a * glob, and refuses a key that names no kind", () => {
		expect(deliveryKindMatches("gate.*", "gate.check")).toBe(true);
		expect(deliveryKindMatches("gate.*", "task.needs_handling")).toBe(false);
		expect(deliveryKindMatches("*", "timer.review_plan")).toBe(true);
		expect(deliveryKindProblem("gate.chek")).toBe(true);
		expect(deliveryKindProblem("custom.deploy")).toBe(false);
		expect(
			orchestratorProblem({
				...DEFAULT_ORCHESTRATOR,
				delivery_models: { "gate.chek": { model: "haiku" } },
			}),
		).toBe('delivery_models."gate.chek"');
		expect(() =>
			interpretConfig({
				version: CONFIG_SCHEMA_VERSION,
				orchestrator: { delivery_models: { "nope.kind": "haiku" } },
			}),
		).toThrow(/delivery_models/u);
	});

	it("reads from config.toml as a model or a table, with delivery switched to scratch", () => {
		const config = interpretConfig({
			version: CONFIG_SCHEMA_VERSION,
			orchestrator: {
				delivery: "scratch",
				delivery_models: {
					"gate.check": "haiku",
					"timer.review_plan": { model: "opus", effort: "low" },
				},
			},
		}).orchestrator;
		expect(config.delivery).toBe("scratch");
		expect(config.delivery_models).toEqual({
			"gate.check": { model: "haiku" },
			"timer.review_plan": { model: "opus", effort: "low" },
		});
		expect(
			interpretConfig({ version: CONFIG_SCHEMA_VERSION }).orchestrator.delivery,
		).toBe("fork");
		expect(() =>
			interpretConfig({
				version: CONFIG_SCHEMA_VERSION,
				orchestrator: { delivery: "sideways" },
			}),
		).toThrow(/orchestrator\.delivery/u);
	});

	it("knows every kind DevHub emits", () => {
		expect([...DELIVERY_KINDS].sort()).toEqual([...EVENT_TYPES].sort());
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
