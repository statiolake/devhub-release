import { kitMarks } from "./taskStore.testKit.js";
import {
	aGateId,
	anEscalationId,
	aTaskId,
	aTaskNumber,
	anEscalationNumber,
} from "../../model/ids.testKit.js";
import { itemAt } from "../../model/github.testKit.js";
import { gateCheck } from "./events.testKit.js";
import { describe, expect, it } from "vitest";
import {
	contextWords,
	deliveryContext,
	formatContext,
	type SessionContext,
} from "./sessionContext.js";
import type { OrchestratorEvent } from "./events.js";
import { withContext } from "../shell/agentEnvironment.js";

const gateChecker: SessionContext = {
	role: "gate-check",
	gateId: aGateId(4),
	delivery: "fork-3",
};
const handler: SessionContext = {
	role: "handler",
	taskId: aTaskId(3),
	escalationId: anEscalationId(5),
	delivery: "fork-2",
};

describe("DEVHUB_CONTEXT", () => {
	it("is written as words", () => {
		const all: SessionContext = {
			role: "handler",
			taskId: aTaskId(3),
			escalationId: anEscalationId(5),
			gateId: aGateId(4),
			item: itemAt("https://github.com/o/r/issues/1"),
			delivery: "fork-2",
		};
		expect(formatContext(all, kitMarks)).toBe(
			"role=handler task=3 esc=5 gate=4 item=https://github.com/o/r/issues/1 delivery=fork-2",
		);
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
		expect(contextWords(handler, kitMarks)).toBe("handler %3 !5 (fork-2)");
		expect(
			contextWords(handler, kitMarks, { also: true, taskIds: [aTaskId(7)] }),
		).toBe("handler %3 !5 (fork-2), also acted on %7");
	});
});

describe("a delivery's context", () => {
	const task = { id: aTaskId(3), number: aTaskNumber(3), title: "t" };
	it("names the one task and escalation of a worded answer", () => {
		const events: OrchestratorEvent[] = [
			{
				type: "person.answered",
				task,
				escalationId: anEscalationId(5),
				number: anEscalationNumber(5),
				title: "q",
				agents: [],
				answers: [],
			},
		];
		expect(deliveryContext("fork-2", events)).toEqual(handler);
	});
	it("marks a custom timer's delivery", () => {
		const events: OrchestratorEvent[] = [
			{ type: "timer.elapsed", name: "朝会", interval: "1d" },
		];
		const context = deliveryContext("fork-4", events);
		expect(context).toEqual({
			role: "handler",
			delivery: "fork-4",
			timer: true,
		});
		expect(formatContext(context, kitMarks)).toContain("timer=1");
	});
	it("is a gate-check of its one gate", () => {
		const events: OrchestratorEvent[] = [gateCheck([{ id: aGateId(4) }])];
		expect(deliveryContext("fork-3", events)).toEqual(gateChecker);
	});
	it("is a gate-check of each of several gates", () => {
		const events: OrchestratorEvent[] = [
			gateCheck([{ id: aGateId(4) }, { id: aGateId(6) }]),
		];
		const context = deliveryContext("fork-3", events);
		expect(context).toEqual({
			role: "gate-check",
			gateIds: [aGateId(4), aGateId(6)],
			delivery: "fork-3",
		});
		expect(formatContext(context, kitMarks)).toContain("gates=4,6");
	});
	it("names no task when the delivery is about several", () => {
		const events: OrchestratorEvent[] = [
			{ type: "person.new_request", task, text: "t" },
			{
				type: "person.new_request",
				task: { id: aTaskId(4), number: aTaskNumber(4), title: "u" },
				text: "u",
			},
		];
		expect(deliveryContext("fork-9", events)).toEqual({
			role: "handler",
			delivery: "fork-9",
		});
	});
});

it("a screening delivery is a leader turn with screen= set", () => {
	const context = deliveryContext("fork-4", [
		{
			type: "devhub.screening",
			task: { id: aTaskId(3), number: aTaskNumber(3), title: "" },
			escalationId: anEscalationId(12),
			conditions: [],
			// Its words name another escalation first: the field decides.
			text: "!7 を引き継いだメンバーが !12「x」(%3) を起票した",
		},
	]);
	expect(context).toMatchObject({
		role: "handler",
		taskId: aTaskId(3),
		screening: [anEscalationId(12)],
		escalationId: anEscalationId(12),
	});
	expect(formatContext(context, kitMarks)).toContain("screen=12");
	// One delivery with anything else in it is not a screening turn.
	expect(
		deliveryContext("fork-5", [
			{
				type: "devhub.screening",
				task: { id: aTaskId(3), number: aTaskNumber(3), title: "" },
				escalationId: anEscalationId(12),
				conditions: [],
				text: "メンバー が !12「x」(%3) を起票した",
			},
			{ type: "timer.review_plan", open: 1, changed: [] },
		]).screening,
	).toBeUndefined();
});
