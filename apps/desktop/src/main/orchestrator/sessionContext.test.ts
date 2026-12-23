import { gateCheck } from "./events.testKit.js";
import { taskId, escalationId, gateId } from "../../model/orchestrationIds.js";
import { describe, expect, it } from "vitest";
import {
	contextWords,
	deliveryContext,
	formatContext,
	parseContext,
	type SessionContext,
} from "./sessionContext.js";
import type { OrchestratorEvent } from "./events.js";
import { withContext } from "../shell/agentEnvironment.js";

const gateChecker: SessionContext = {
	role: "gate-check",
	gate: gateId(4),
	delivery: "fork-3",
};
const handler: SessionContext = {
	role: "handler",
	task: taskId(3),
	escalation: escalationId(5),
	delivery: "fork-2",
};

describe("DEVHUB_CONTEXT", () => {
	it("is written and read back, and anything DevHub did not write reads as none", () => {
		const all: SessionContext = {
			role: "handler",
			task: taskId(3),
			escalation: escalationId(5),
			gate: gateId(4),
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
		expect(contextWords(handler, { also: true, tasks: [taskId(7)] })).toBe(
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
		const events = [gateCheck([{ id: gateId(4) }])];
		expect(deliveryContext("fork-3", events)).toEqual(gateChecker);
	});
	it("is a gate-check of each of several gates, read back from its variable", () => {
		const events = [gateCheck([{ id: gateId(4) }, { id: gateId(6) }])];
		const context = deliveryContext("fork-3", events);
		expect(context).toEqual({
			role: "gate-check",
			gates: [4, 6],
			delivery: "fork-3",
		});
		expect(parseContext(formatContext(context))).toEqual(context);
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
