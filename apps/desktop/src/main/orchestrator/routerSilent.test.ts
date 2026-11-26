/*
 * `delivery = "scratch"` with `review` off: nothing DevHub does reaches the
 * router. Handlers take every delivery, init's board look is the first
 * plan review, a handler that could not start goes to the ladder, and
 * only the person typing in the router's own conversation reaches it.
 */
import { GRANT_HEAD } from "../../model/orchestratorPermissions.js";
import { describe, expect, it } from "vitest";
import {
	DEFAULT_ORCHESTRATOR,
	deliveryPurpose,
} from "../../model/orchestratorSettings.js";
import { DecisionLog } from "./decisions.js";
import { type OrchestratorEvent, withoutStanding } from "./events.js";
import {
	ForkPool,
	SUMMARY_BATCH,
	scratchMessage,
	type ForkDelivery,
	type ForkPorts,
} from "./forks.js";
import { OrchestratorService, type LiveAgent } from "./orchestratorService.js";
import { TaskStore } from "./taskStore.js";

const ORCH = "orch-0000";
const tick = async () => {
	for (let at = 0; at < 5; at++)
		await new Promise((done) => setTimeout(done, 0));
};

function stalled(task: number): OrchestratorEvent {
	return {
		type: "task.needs_handling",
		subject: { kind: "task", task: { id: task, title: `t${String(task)}` } },
		breach: { clause: "needs_handling" },
	};
}

function delivery(...events: OrchestratorEvent[]): ForkDelivery {
	return { texts: events.map((one) => `[${one.type}]`), events };
}

function pool(options: {
	quiet: boolean;
	review?: boolean;
	start?: () => Promise<string>;
	summary?: string;
}) {
	const routed: string[] = [];
	const started: Parameters<ForkPorts["start"]>[0][] = [];
	const passEnded: (readonly OrchestratorEvent[])[] = [];
	const failed: string[] = [];
	const agents = new Map<string, string>();
	let seq = 0;
	const forks = new ForkPool({
		enabled: () => true,
		problem: () => undefined,
		busy: () => false,
		scratch: () => true,
		quiet: () => options.quiet,
		routeSummaries: () => options.review !== true,
		purposeFor: (events) => deliveryPurpose(events.map((event) => event.type)),
		start: (request) => {
			started.push(request);
			if (options.start !== undefined) return options.start();
			seq += 1;
			const id = `handler-${String(seq)}`;
			agents.set(id, "working");
			return Promise.resolve(id);
		},
		finished: () => Promise.resolve(options.summary ?? "決めた"),
		close: () => undefined,
		passEnded: (events) => passEnded.push(events),
		failed: (failure) => failed.push(failure.reason),
		needsSession: () => undefined,
		deliver: (_id, text) => routed.push(text),
		setTimer: (_ms, run) => {
			run();
			return { cancel: () => undefined };
		},
	});
	const view = () => [
		{ id: ORCH, status: "idle" },
		...[...agents].map(([id, status]) => ({ id, status })),
	];
	const finishAll = async () => {
		forks.observe(view());
		for (const id of agents.keys()) agents.set(id, "idle");
		forks.observe(view());
		await tick();
		agents.clear();
	};
	return { forks, routed, started, passEnded, failed, finishAll, view };
}

describe("scratch with review off: the router is sent nothing", () => {
	it("sends no summary to the router, a 「リーダーへ:」 line and a full batch included", async () => {
		const run = pool({ quiet: true, summary: "リーダーへ: 見て" });
		for (let at = 0; at < SUMMARY_BATCH + 1; at++)
			run.forks.offer(ORCH, delivery(stalled(at + 1)));
		await tick();
		await run.finishAll();
		// The router in a turn of its own (the person typing to it): nothing piggybacks.
		run.forks.observe([{ id: ORCH, status: "working" }]);
		expect(run.routed).toEqual([]);
		expect(run.forks.pending).toEqual([]);
	});

	it("tells the handlers to act themselves, not to write to the router", () => {
		const text = scratchMessage(delivery(stalled(1)), ORCH);
		expect(text).not.toContain("リーダーにも届ける");
		expect(text).not.toContain("リーダーへ:");
	});

	it("hands devhub.init to a handler on handler", () => {
		const run = pool({ quiet: true });
		expect(run.forks.offer(ORCH, delivery({ type: "devhub.init" }))).toBe(true);
		expect(run.started.map((one) => one.purpose)).toEqual(["handler"]);
		expect(run.routed).toEqual([]);
	});

	it("sends a handler that could not start to the ladder, not the router", async () => {
		const run = pool({
			quiet: true,
			start: () => Promise.reject(new Error("launch failed")),
		});
		run.forks.offer(ORCH, delivery(stalled(3)));
		await tick();
		expect(run.failed).toHaveLength(1);
		expect(run.passEnded).toHaveLength(1);
		expect(run.routed).toEqual([]);
	});

	it("sends a handler that broke to the ladder, not the router", async () => {
		const run = pool({ quiet: true });
		run.forks.offer(ORCH, delivery(stalled(3)));
		await tick();
		run.forks.observe([{ id: ORCH, status: "idle" }]);
		expect(run.failed).toEqual(["its agent went before it summarised"]);
		expect(run.passEnded).toHaveLength(1);
		expect(run.routed).toEqual([]);
	});

	it("leaves fork mode as it was: summaries, init and a failed start reach the router", async () => {
		const run = pool({ quiet: false, summary: "リーダーへ: 見て" });
		expect(run.forks.offer(ORCH, delivery({ type: "devhub.init" }))).toBe(
			false,
		);
		for (let at = 0; at < SUMMARY_BATCH; at++)
			run.forks.offer(ORCH, delivery(stalled(at + 1)));
		await tick();
		await run.finishAll();
		expect(run.routed.some((one) => one.startsWith("[fork]"))).toBe(true);
		const failing = pool({
			quiet: false,
			start: () => Promise.reject(new Error("launch failed")),
		});
		failing.forks.offer(ORCH, delivery(stalled(3)));
		await tick();
		expect(failing.routed).toEqual(["[task.needs_handling]"]);
		expect(failing.passEnded).toEqual([]);
	});
});

describe("the service, scratch with review off", () => {
	function world(review: "on" | "off" = "off") {
		const store = TaskStore.inMemory();
		const sent: { to: string; text: string }[] = [];
		const started: string[] = [];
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
			store,
			decisions: DecisionLog.inMemory(),
			agents: () => agents,
			settings: () => ({
				...DEFAULT_ORCHESTRATOR,
				event_prompt: "{EVENT}",
				delivery: "scratch",
				review,
			}),
			startProblem: () => undefined,
			deliver: (to, text) => sent.push({ to, text: withoutStanding(text) }),
			busy: () => false,
			publish: () => undefined,
			forks: {
				problem: () => undefined,
				start: (request) => {
					started.push(request.text);
					const id = `handler-${String(agents.length)}`;
					agents.push({
						id,
						name: request.label,
						workspaceId: "w",
						workspaceLabel: "w",
						status: "idle",
						stopping: false,
					});
					return Promise.resolve(id);
				},
				finished: () => Promise.resolve("決めた"),
				close: () => undefined,
			},
			setTimer: () => ({ cancel: () => undefined }),
			mode: "full",
		});
		return { service, sent, started, store };
	}

	it("sends no devhub.init: the first plan review goes to a handler at once", async () => {
		const run = world();
		run.service.newTask({ title: "移行" });
		run.service.assign(ORCH);
		run.service.observe();
		await tick();
		expect(run.sent.filter((one) => one.to === ORCH)).toEqual([]);
		expect(run.started.some((one) => one.includes("devhub.init"))).toBe(false);
		expect(run.started.some((one) => /review_plan|計画/u.test(one))).toBe(true);
	});

	it("sends nothing at start when no task is open", async () => {
		const run = world();
		run.service.assign(ORCH);
		run.service.observe();
		await tick();
		expect(run.sent.filter((one) => one.to === ORCH)).toEqual([]);
		expect(run.started).toEqual([]);
	});

	it("still sends init to the reviewer with review on", async () => {
		const run = world("on");
		run.service.assign(ORCH);
		await tick();
		expect(
			run.sent.some((one) => one.to === ORCH) ||
				run.started.some((one) => one.includes("起動しました")),
		).toBe(true);
	});

	it("hands the person's board answer to a handler, not the router", async () => {
		const run = world();
		run.service.assign(ORCH);
		run.service.observe();
		await tick();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown:
				"## 決めてほしいこと\nどうするか\n\n## マスターに聞く理由\n本番の挙動が変わり、取り消せない",
		});
		run.started.length = 0;
		await run.service.answer(one.id, "承認したい、ただし夜に");
		await tick();
		expect(
			run.started.some((text) => text.includes(`esc=${String(one.id)}`)),
		).toBe(true);
		expect(run.sent.filter((one) => one.to === ORCH)).toEqual([]);
	});

	it("passes the person's own start prompt to the router: direct words reach it", () => {
		const run = world();
		run.service.assign(ORCH, "こんにちは");
		expect(run.sent).toHaveLength(1);
		expect(run.sent[0]?.to).toBe(ORCH);
		// The person's words first, then the grant DevHub says for them.
		expect(run.sent[0]?.text.startsWith("こんにちは")).toBe(true);
		expect(run.sent[0]?.text).toContain(GRANT_HEAD);
	});
});
