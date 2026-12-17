import { describe, expect, it } from "vitest";
import {
	contextWords,
	deliveryContext,
	formatContext,
	judge,
	mastersOwn,
	parseContext,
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

describe("the rule table", () => {
	it("is each verb's card's class: a member's upkeep runs and the leader is told, only the master's own and the leader's alone are refused, and no read is refused anyone", () => {
		for (const verb of Object.keys(VERB_CARDS) as CardedVerb[]) {
			const { class: kind } = VERB_CARDS[verb];
			// The verb's own fields beside: only what the rule reads matters.
			const member = judge(
				worker,
				cmd({ verb, id: 12, task: 12, sets: [], order: [] }),
			);
			if (mastersOwn(verb))
				expect(member.refusal, verb).toMatch(/マスターの操作/u);
			else if (verb === "escalation-screen")
				expect(member.refusal, verb).toMatch(/リーダーの代理判断の番/u);
			else expect(member.refusal, verb).toBeUndefined();
			// Refused (the master's own, the leader's alone): not run, no route.
			if (
				(kind === "upkeep" || kind === "gate") &&
				!mastersOwn(verb) &&
				verb !== "escalation-screen"
			)
				expect(member.route, verb).toMatch(/^(tell|request)$/u);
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

	it("a worker: its own task's acts run as they are; another task's, upkeep and the leader's acts run and the leader is told; task drop and cleanup are asked of the leader", () => {
		expect(
			judge(worker, cmd({ verb: "task-link", id: 12, links: [] })),
		).toEqual({ also: false });
		expect(judge(worker, cmd({ verb: "escalation-new", task: 12 }))).toEqual({
			also: false,
		});
		expect(judge(worker, cmd({ verb: "agent-send" }))).toEqual({
			also: false,
		});
		expect(judge(worker, cmd({ verb: "task-show", id: 7 }))).toEqual({
			also: false,
		});
		for (const verb of ["task-edit", "task-workflow-enter"])
			for (const id of [7, 12])
				expect(judge(worker, cmd({ verb, id }))).toMatchObject({
					route: "tell",
				});
		expect(judge(worker, cmd({ verb: "agent-forward" }))).toMatchObject({
			route: "tell",
		});
		expect(judge(worker, cmd({ verb: "task-done", id: 7 }))).toEqual({
			also: true,
			route: "tell",
		});
		expect(judge(worker, cmd({ verb: "agent-new", task: 7 }))).toEqual({
			also: true,
			route: "tell",
		});
		expect(
			judge(worker, cmd({ verb: "escalation-withdraw", id: 1 })),
		).toMatchObject({ route: "tell" });
		expect(
			judge(worker, cmd({ verb: "task-priority", order: [12, 1] })),
		).toMatchObject({ route: "tell" });
		for (const verb of ["task-drop", "task-cleanup"])
			expect(judge(worker, cmd({ verb, id: 12 }))).toEqual({
				also: false,
				route: "request",
			});
		// Nothing a member does is refused but the master's own and the
		// screener's verdict, each saying what to do and how to report it.
		expect(judge(worker, cmd({ verb: "secrets-list" })).refusal).toMatch(
			/escalation new --task 12[\s\S]*trouble new .*--task 12/u,
		);
		expect(
			judge(worker, cmd({ verb: "escalation-screen", id: 1 })).refusal,
		).toMatch(/escalation new で上げ/u);
	});
	it("the gate checker: anything, other subjects said as also acted on", () => {
		expect(judge(gateCheck, cmd({ verb: "task-gate-pass", id: 4 }))).toEqual({
			also: false,
		});
		expect(judge(gateCheck, cmd({ verb: "task-gate-wait", id: 5 }))).toEqual({
			also: true,
		});
		for (const verb of ["task-gate-remove", "task-edit"])
			expect(judge(gateCheck, cmd({ verb, id: 5 })).refusal).toBeUndefined();
		expect(
			judge(gateCheck, cmd({ verb: "escalation-new", task: 1 })).refusal,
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
		).toMatch(/は会話を読みません[\s\S]*answer --text[\s\S]*trouble new/u);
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
