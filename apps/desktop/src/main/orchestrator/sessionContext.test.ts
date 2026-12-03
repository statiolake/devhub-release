import { describe, expect, it } from "vitest";
import {
	contextWords,
	deliveryContext,
	formatContext,
	judge,
	parseContext,
	withContextDefaults,
	type SessionContext,
} from "./sessionContext.js";
import type { TellCommand } from "../cli/tell/command.js";
import type { OrchestratorEvent } from "./events.js";
import { withContext } from "../shell/agentWiring.js";

const worker: SessionContext = { role: "worker", task: 12 };
const gateCheck: SessionContext = {
	role: "gate-check",
	gate: 4,
	delivery: "fork-3",
};
const handler: SessionContext = {
	role: "handler",
	task: 3,
	escalation: 5,
	delivery: "fork-2",
};
const cmd = (command: Record<string, unknown>) =>
	command as unknown as TellCommand;

describe("DEVHUB_CONTEXT", () => {
	it("is written and read back, and anything DevHub did not write reads as none", () => {
		const all: SessionContext = {
			role: "handler",
			task: 3,
			escalation: 5,
			gate: 4,
			item: "https://github.com/o/r/issues/1",
			delivery: "fork-2",
		};
		expect(formatContext(all)).toBe(
			"role=handler task=3 esc=5 gate=4 item=https://github.com/o/r/issues/1 delivery=fork-2",
		);
		expect(parseContext(formatContext(all))).toEqual(all);
		expect(parseContext("role=router")).toEqual({ role: "router" });
		expect(parseContext(undefined)).toBeUndefined();
		expect(parseContext("role=boss")).toBeUndefined();
		expect(parseContext("hello")).toBeUndefined();
	});

	it("is put on a session's command, beside its own variables", () => {
		const command = { file: "claude", args: [], env: { A: "1" } };
		expect(withContext(command, "role=worker task=1").env).toEqual({
			A: "1",
			DEVHUB_CONTEXT: "role=worker task=1",
		});
		expect(withContext(command, undefined)).toBe(command);
	});

	it("is read by one helper, acts on another subject said", () => {
		expect(contextWords(handler)).toBe("handler %3 !5 (fork-2)");
		expect(contextWords(handler, { also: true, tasks: [7] })).toBe(
			"handler %3 !5 (fork-2), also acted on %7",
		);
	});
});

describe("a delivery's context", () => {
	const task = { id: 3, title: "t" };
	it("names the one task and escalation of a worded answer", () => {
		const events = [
			{ type: "human.answered", task, escalationId: 5, title: "q", agents: [] },
		] as unknown as OrchestratorEvent[];
		expect(deliveryContext("fork-2", events)).toEqual(handler);
	});
	it("marks a custom timer's delivery, read back from its variable", () => {
		const events = [
			{ type: "timer.elapsed", name: "朝会", interval: "1d" },
		] as unknown as OrchestratorEvent[];
		const context = deliveryContext("fork-4", events);
		expect(context).toEqual({
			role: "handler",
			delivery: "fork-4",
			timer: true,
		});
		expect(parseContext(formatContext(context))).toEqual(context);
	});
	it("is a gate-check of its one gate", () => {
		const events = [
			{
				type: "gate.check",
				subject: { kind: "plan", node: "g4", key: "g4" },
			},
		] as unknown as OrchestratorEvent[];
		expect(deliveryContext("fork-3", events)).toEqual(gateCheck);
	});
	it("is a gate-check of each of several gates, read back from its variable", () => {
		const events = ["g4", "g6"].map((node) => ({
			type: "gate.check",
			subject: { kind: "plan", node, key: node },
		})) as unknown as OrchestratorEvent[];
		const context = deliveryContext("fork-3", events);
		expect(context).toEqual({
			role: "gate-check",
			gates: [4, 6],
			delivery: "fork-3",
		});
		expect(parseContext(formatContext(context))).toEqual(context);
		for (const id of [4, 6])
			expect(judge(context, cmd({ verb: "task-gate-pass", id }))).toEqual({
				also: false,
			});
		// Not only its own: another gate is acted on too, recorded as also.
		expect(judge(context, cmd({ verb: "task-gate-wait", id: 7 }))).toEqual({
			also: true,
		});
	});
	it("names no task when the delivery is about several", () => {
		const events = [
			{ type: "human.new_request", task },
			{ type: "human.new_request", task: { id: 4, title: "u" } },
		] as unknown as OrchestratorEvent[];
		expect(deliveryContext("fork-9", events)).toEqual({
			role: "handler",
			delivery: "fork-9",
		});
	});
});

describe("defaults from the context", () => {
	it("fills --task, the Issue, the escalation, the gate and a worker's own --agent", () => {
		const ctx: SessionContext = {
			role: "worker",
			task: 12,
			item: "https://github.com/o/r/issues/9",
		};
		expect(withContextDefaults(["agent", "new", "--gui"], ctx, "a1")).toEqual([
			"agent",
			"new",
			"--gui",
			"--task",
			"12",
		]);
		expect(
			withContextDefaults(["issue", "assign", "--gui"], ctx, "a1"),
		).toEqual([
			"issue",
			"assign",
			"https://github.com/o/r/issues/9",
			"--gui",
			"--task",
			"12",
		]);
		expect(
			withContextDefaults(["escalation", "new", "--title", "q"], ctx, "a1"),
		).toEqual([
			"escalation",
			"new",
			"--title",
			"q",
			"--task",
			"12",
			"--agent",
			"a1",
		]);
		// A 「DevHub への要望:」 with no --task is a task of its own: nothing put in.
		const request = ["escalation", "new", "--title", "DevHub への要望: x"];
		expect(withContextDefaults(request, ctx, "a1")).toEqual(request);
		// On one's own task, named: its contact too.
		expect(
			withContextDefaults([...request, "--task", "12"], ctx, "a1"),
		).toEqual([...request, "--task", "12", "--agent", "a1"]);
		expect(
			withContextDefaults(
				["escalation", "withdraw", "--note", "x"],
				handler,
				"h",
			),
		).toEqual(["escalation", "withdraw", "5", "--note", "x"]);
		expect(
			withContextDefaults(["task", "gate", "pass"], gateCheck, "g"),
		).toEqual(["task", "gate", "pass", "4"]);
	});
	it("keeps what is given, and gives nothing without a context", () => {
		expect(
			withContextDefaults(["agent", "new", "--task", "7"], worker, "a1"),
		).toEqual(["agent", "new", "--task", "7"]);
		expect(
			withContextDefaults(["escalation", "withdraw", "9"], handler, "h"),
		).toEqual(["escalation", "withdraw", "9"]);
		expect(withContextDefaults(["agent", "new"], undefined, "a1")).toEqual([
			"agent",
			"new",
		]);
	});
});

describe("the rule table", () => {
	it("a worker: its own task's acts allowed, another task's and upkeep refused", () => {
		expect(
			judge(worker, cmd({ verb: "task-link", id: 12, links: [] })),
		).toEqual({ also: false });
		expect(
			judge(worker, cmd({ verb: "escalation-new", task: 12 })).refusal,
		).toBeUndefined();
		expect(judge(worker, cmd({ verb: "agent-send" })).refusal).toBeUndefined();
		expect(judge(worker, cmd({ verb: "task-show", id: 7 }))).toEqual({
			also: false,
		});
		expect(judge(worker, cmd({ verb: "task-edit", id: 7 })).refusal).toMatch(
			/acts on its own task only: %7/u,
		);
		expect(judge(worker, cmd({ verb: "agent-new", task: 7 })).refusal).toMatch(
			/own task only/u,
		);
		expect(
			judge(worker, cmd({ verb: "escalation-withdraw", id: 1 })).refusal,
		).toMatch(/upkeep/u);
		expect(
			judge(worker, cmd({ verb: "task-priority", order: [12, 1] })).refusal,
		).toMatch(/upkeep/u);
	});
	it("the gate checker: met or not (pass / wait) only", () => {
		expect(judge(gateCheck, cmd({ verb: "task-gate-pass", id: 4 }))).toEqual({
			also: false,
		});
		expect(judge(gateCheck, cmd({ verb: "task-gate-wait", id: 5 }))).toEqual({
			also: true,
		});
		expect(
			judge(gateCheck, cmd({ verb: "task-gate-remove", id: 5 })).refusal,
		).toMatch(/only says whether a gate is met/u);
		expect(
			judge(gateCheck, cmd({ verb: "escalation-new", task: 1 })).refusal,
		).toMatch(/only says whether a gate is met/u);
		expect(judge(gateCheck, cmd({ verb: "task-edit", id: 1 })).refusal).toMatch(
			/only says whether a gate is met/u,
		);
		expect(
			judge(gateCheck, cmd({ verb: "task-plan" })).refusal,
		).toBeUndefined();
	});
	it("a handler: anything, other subjects allowed, said as also acted on", () => {
		expect(judge(handler, cmd({ verb: "task-edit", id: 3 }))).toEqual({
			also: false,
		});
		expect(judge(handler, cmd({ verb: "task-edit", id: 8 }))).toEqual({
			also: true,
		});
		expect(judge(handler, cmd({ verb: "escalation-withdraw", id: 6 }))).toEqual(
			{ also: true },
		);
	});
	it("the router: anything", () => {
		expect(
			judge({ role: "router" }, cmd({ verb: "task-priority", order: [1, 2] })),
		).toEqual({ also: false });
	});
});

it("limits a screening turn to the assigned escalation", () => {
	const context = { role: "handler", screening: [12] } as const;
	expect(
		judge(context, cmd({ verb: "agent-read", agent: "member" })).refusal,
	).toMatch(/return it to the member/u);
	expect(
		judge(context, cmd({ verb: "escalation-show", id: 13 })).refusal,
	).toBeDefined();
	expect(
		judge(context, cmd({ verb: "escalation-show", id: 12 })).refusal,
	).toBeUndefined();
});
