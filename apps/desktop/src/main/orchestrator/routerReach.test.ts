/*
 * What reaches the router now that every delivery is a fork of it:
 * `devhub.init`, a delivery whose fork could not start — and never the
 * forks' summaries (the master's answers reach it from the service,
 * `orchestratorService.test.ts`).
 */
import { describe, expect, it } from "vitest";
import { deliveryPurpose } from "../../model/orchestratorSettings.js";
import { type OrchestratorEvent } from "./events.js";
import { ForkPool, type ForkDelivery, type ForkPorts } from "./forks.js";

const ORCH = "orch-0000";
const tick = async () => {
	for (let at = 0; at < 5; at++)
		await new Promise((done) => setTimeout(done, 0));
};

function stalled(task: number): OrchestratorEvent {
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

function delivery(...events: OrchestratorEvent[]): ForkDelivery {
	return { texts: events.map((one) => `[${one.type}]`), events };
}

function pool(options: { start?: () => Promise<string>; summary?: string }) {
	const routed: string[] = [];
	const started: Parameters<ForkPorts["start"]>[0][] = [];
	const agents = new Map<string, string>();
	let seq = 0;
	const forks = new ForkPool({
		enabled: () => true,
		problem: () => undefined,
		purposeFor: (events) => deliveryPurpose(events.map((event) => event.type)),
		start: (request) => {
			started.push(request);
			if (options.start !== undefined) return options.start();
			seq += 1;
			const id = `fork-agent-${String(seq)}`;
			agents.set(id, "working");
			return Promise.resolve(id);
		},
		finished: () =>
			Promise.resolve({ over: true, text: options.summary ?? "決めた" }),
		close: () => undefined,
		needsSession: () => undefined,
		deliver: (_id, text) => {
			routed.push(text);
			return {};
		},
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
	return { forks, routed, started, finishAll };
}

describe("what reaches the router with every delivery a fork", () => {
	it("forks every delivery on the router's own model, a gate check on gate_checker", () => {
		const run = pool({});
		run.forks.offer(ORCH, delivery(stalled(1)));
		run.forks.offer(
			ORCH,
			delivery({
				type: "gate.check",
				subject: { kind: "plan", node: "g5", key: "gate checks" },
				breach: { clause: "check_due", detail: "満たされていますか？" },
				lines: ["gate=5 「Bob の承認」 by human: Bob"],
				conditions: [],
			} as OrchestratorEvent),
		);
		expect(run.started.map((one) => one.purpose)).toEqual([
			undefined,
			"gate_checker",
		]);
	});

	it("tells the router nothing of what its forks did, however many end, whatever they say", async () => {
		const run = pool({ summary: "リーダーへ: 見て" });
		for (let at = 0; at < 9; at++)
			run.forks.offer(ORCH, delivery(stalled(at + 1)));
		await tick();
		await run.finishAll();
		expect(run.routed).toEqual([]);
	});

	it("keeps devhub.init for the router itself", () => {
		const run = pool({});
		expect(run.forks.offer(ORCH, delivery({ type: "devhub.init" }))).toBe(
			"router",
		);
	});

	it("routes a delivery whose fork could not start to the router", async () => {
		const run = pool({
			start: () => Promise.reject(new Error("launch failed")),
		});
		run.forks.offer(ORCH, delivery(stalled(3)));
		await tick();
		expect(run.routed).toEqual(["[task.notice]"]);
	});
});
