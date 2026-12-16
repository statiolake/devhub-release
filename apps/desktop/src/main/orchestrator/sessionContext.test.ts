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
import {
	VERB_CARDS,
	verbsOfClass,
	type CardedVerb,
} from "../../model/ruleCards.js";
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
			{
				type: "person.answered",
				task,
				escalationId: 5,
				title: "q",
				agents: [],
			},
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
			{ type: "person.new_request", task },
			{ type: "person.new_request", task: { id: 4, title: "u" } },
		] as unknown as OrchestratorEvent[];
		expect(deliveryContext("fork-9", events)).toEqual({
			role: "handler",
			delivery: "fork-9",
		});
	});
});

describe("defaults from the context", () => {
	it("fills task and escalation context while requiring explicit issue assign arguments", () => {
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
		).toEqual(["issue", "assign", "--gui"]);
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
		// A leader's on its subject task: that task, and no contact put in
		// (the leader names it: --agent).
		const request = ["escalation", "new", "--title", "x"];
		expect(
			withContextDefaults(request, { ...ctx, role: "handler" }, "a1"),
		).toEqual([...request, "--task", "12"]);
		// A member's is about its own task.
		expect(withContextDefaults(request, ctx, "a1")).toEqual([
			...request,
			"--task",
			"12",
			"--agent",
			"a1",
		]);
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
	it("is each verb's card's class: a member is refused all upkeep on its own task, and no read is refused anyone", () => {
		for (const verb of Object.keys(VERB_CARDS) as CardedVerb[]) {
			const { class: kind } = VERB_CARDS[verb];
			// The verb's own fields beside: only what the rule reads matters.
			const member = judge(
				worker,
				cmd({ verb, id: 12, task: 12, sets: [], order: [] }),
			);
			if (kind === "upkeep" || kind === "gate")
				expect(member.refusal, verb).toMatch(/upkeep/u);
			else expect(member.refusal, verb).toBeUndefined();
			if (kind === "read" || kind === "transcript")
				for (const context of [worker, gateCheck, handler])
					expect(
						judge(context, cmd({ verb, id: 99, sets: [], order: [] })),
						verb,
					).toEqual({
						also: false,
					});
		}
		expect(verbsOfClass("gate")).toEqual(
			new Set(["task-gate-pass", "task-gate-wait", "task-gate-edit"]),
		);
	});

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
		// A task's edits and its workflow entry are the leader's (their
		// cards' class, `upkeep`): refused on its own task too. This pinned
		// only "another task's" before, while its own went through.
		for (const verb of ["task-edit", "task-workflow-enter"])
			for (const id of [7, 12])
				expect(judge(worker, cmd({ verb, id })).refusal).toMatch(
					/does not do the orchestrator's upkeep/u,
				);
		expect(judge(worker, cmd({ verb: "task-done", id: 7 })).refusal).toMatch(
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

it("a leader turn screening: never an agent's conversation; the rest as any leader turn", () => {
	const context = {
		role: "handler",
		task: 3,
		screening: [12],
		escalation: 12,
	} as const;
	// Every verb that reads a conversation is refused, read-only or not.
	for (const verb of [
		"agent-read",
		"agent-show",
		"agent-wait",
		"agent-requests",
		"session-list",
	])
		expect(
			judge(context, cmd({ verb, agent: "member" })).refusal,
			verb,
		).toMatch(/does not read an agent's conversation[\s\S]*send-back/u);
	// It reads the report and its task.
	for (const verb of ["escalation-show", "task-show", "status"])
		expect(judge(context, cmd({ verb, id: 12 })).refusal, verb).toBeUndefined();
	// Its verdict, and anything else a leader turn does.
	expect(judge(context, cmd({ verb: "escalation-screen", id: 12 }))).toEqual({
		also: false,
	});
	// The same turn not screening reads transcripts.
	const { screening: _s, ...plain } = context;
	void _s;
	expect(
		judge(plain, cmd({ verb: "agent-read", agent: "member" })).refusal,
	).toBeUndefined();
	// A decoy is anyone's to choose: its answer is the guidance.
	expect(
		judge(context, cmd({ verb: "decoy", name: "screen_incomplete" })).refusal,
	).toBeUndefined();
});

it("a screening delivery is a leader turn with screen= set, kept through DEVHUB_CONTEXT", () => {
	const context = deliveryContext("fork-4", [
		{
			type: "devhub.screening",
			task: { id: 3 },
			escalationId: 12,
			// Its words name another escalation first: the field decides.
			text: "!7 を引き継いだメンバーが !12「x」(%3) を起票した",
		},
	] as never);
	expect(context).toMatchObject({
		role: "handler",
		task: 3,
		screening: [12],
		escalation: 12,
	});
	expect(formatContext(context)).toContain("screen=12");
	expect(parseContext(formatContext(context))).toEqual(context);
	// One delivery with anything else in it is not a screening turn.
	expect(
		deliveryContext("fork-5", [
			{
				type: "devhub.screening",
				task: { id: 3 },
				escalationId: 12,
				text: "メンバー が !12「x」(%3) を起票した",
			},
			{ type: "timer.review_plan" },
		] as never).screening,
	).toBeUndefined();
});
