/*
 * What reaches the router now that every delivery is a fork of it:
 * `devhub.init`, a delivery whose fork could not start — and never the
 * forks' summaries (the master's answers reach it from the service,
 * `orchestratorService.test.ts`).
 */
import { type AgentId } from "../../model/ids.js";
import { gateCheck } from "./events.testKit.js";
import { taskId, type TaskId, gateId } from "../../model/orchestrationIds.js";
import type { AgentStatus } from "../../model/agentStatus.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { agentAs } from "../../model/agents.testKit.js";
import { describe, expect, it } from "vitest";
import { deliveryPurpose } from "../../model/orchestratorPurposes.js";
import { type OrchestratorEvent } from "./events.js";
import { ForkPool, type ForkPorts } from "./forks.js";
import type { ForkDelivery } from "./forkDelivery.js";

const ORCH = anAgentId("orch-0000");
const tick = async () => {
	for (let at = 0; at < 5; at++)
		await new Promise((done) => setTimeout(done, 0));
};

function stalled(task: TaskId): OrchestratorEvent {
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

function pool(options: { start?: () => Promise<AgentId>; summary?: string }) {
	const routed: string[] = [];
	const started: Parameters<ForkPorts["start"]>[0][] = [];
	const agents = new Map<string, AgentStatus>();
	let seq = 0;
	const forks = new ForkPool({
		network: { away: false, backAt: undefined },
		enabled: () => true,
		problem: () => undefined,
		purposeFor: (events) => deliveryPurpose(events.map((event) => event.type)),
		start: (request) => {
			started.push(request);
			if (options.start !== undefined) return options.start();
			seq += 1;
			const id = anAgentId(`fork-agent-${String(seq)}`);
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
		agentAs({ id: ORCH }),
		...[...agents].map(([id, status]) =>
			agentAs({ id: anAgentId(id), status }),
		),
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
		run.forks.offer(ORCH, delivery(stalled(taskId(1))));
		run.forks.offer(ORCH, delivery(gateCheck([{ id: gateId(5) }])));
		expect(run.started.map((one) => one.purpose)).toEqual([
			undefined,
			"gate_checker",
		]);
	});

	it("tells the router nothing of what its forks did, however many end, whatever they say", async () => {
		const run = pool({ summary: "リーダーへ: 見て" });
		for (let at = 0; at < 9; at++)
			run.forks.offer(ORCH, delivery(stalled(taskId(at + 1))));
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
		run.forks.offer(ORCH, delivery(stalled(taskId(3))));
		await tick();
		expect(run.routed).toEqual(["[task.notice]"]);
	});
});
