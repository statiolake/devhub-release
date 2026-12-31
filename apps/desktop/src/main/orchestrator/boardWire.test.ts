import { kitMarks } from "./taskStore.testKit.js";
import { entryId } from "../../model/conversation.js";
import { taskSubject } from "../../model/subject.js";
import {
	anAgentId,
	anEscalationId,
	aTaskId,
	aTroubleId,
	anEscalationNumber,
	aTroubleNumber,
} from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import type { Escalation } from "../../model/escalations.js";
import type { Trouble } from "../../model/troubles.js";
import { escalationTold, escalationWire, troubleWire } from "./boardWire.js";

describe("what leaves main of what the store keeps", () => {
	it("of an escalation: what is read of it, and nothing kept for DevHub alone", () => {
		const read = {
			id: anEscalationId(4),
			number: anEscalationNumber(4),
			taskId: aTaskId(1),
			title: "q",
			question: { markdown: "b", at: 1, options: ["A"] },
			links: ["https://example.com/a"],
			linkLabels: { "https://example.com/a": "the page" },
			createdAt: 1,
			origin: "devhub",
			kind: "question",
		} as const;
		const kept: Escalation = {
			...read,
			answer: { markdown: "A", at: 2, option: "A", accepted: true },
			summary: "for the leader",
			condition: {
				subject: taskSubject(aTaskId(1)),
				kind: "usage_limit",
				marks: { agentId: anAgentId("a"), cli: "claude", entry: entryId("e1") },
			},
		};
		expect(escalationWire(kept)).toEqual({
			...read,
			answer: { markdown: "A", at: 2, option: "A" },
			state: "answered",
			subject: "usage_limit agent=a cli=claude entry=e1",
		});
		// An Agent goes on with the answer: a command says that the
		// recommendation was taken, on the escalation and on its task.
		expect(escalationTold(kept)).toEqual({
			...escalationWire(kept),
			answer: { markdown: "A", at: 2, option: "A", accepted: true },
		});
	});

	it("of a trouble: who revised it and when, by the name they go by, without the words it had", () => {
		const read = {
			id: aTroubleId(2),
			number: aTroubleNumber(2),
			blocking: true,
			origin: "devhub",
			title: "t",
			markdown: "b",
			reason: { message: "EACCES", shown: "権限がありません" },
			at: 1,
		} as const;
		const was = { title: "before", markdown: "before" };
		const kept: Trouble = {
			...read,
			taskId: aTaskId(1),
			revisions: [
				{ ...was, at: 2, by: { kind: "agent", agentId: anAgentId("agent-1") } },
				{ ...was, at: 3, by: { kind: "person" } },
			],
		};
		expect(
			troubleWire(kept, kitMarks, (id) =>
				id.kind === "agent" && id.agentId === "agent-1" ? "worker" : undefined,
			),
		).toEqual({
			...read,
			revised: [
				{ at: 2, by: { kind: "agent", agentId: "agent-1" }, name: "worker" },
				{ at: 3, by: { kind: "person" } },
			],
		});
	});
});
