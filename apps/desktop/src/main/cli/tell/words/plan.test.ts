import {
	aGateId,
	aNode,
	aTaskId,
	aMarkedNode,
} from "../../../../model/ids.testKit.js";
import { aFailureShown } from "../../../../model/failedAct.testKit.js";
import {
	aTaskWire,
	aGateWire,
	aPlanNodeWire,
} from "../../../../ipc/orchestratorBoard.testKit.js";
import { describe, expect, it } from "vitest";
import type {
	GateWire,
	OrchestratorBoardWire,
	TaskWire,
} from "../../../../ipc/orchestratorBoard.js";
import { gateLine, planLines, planText } from "./plan.js";
import { whenWords } from "./time.js";
import { fakeOf } from "../../../../model/fake.testKit.js";

const now = new Date(2026, 0, 5, 12, 0).getTime();
const task: TaskWire = aTaskWire({
	id: aTaskId(1),
	rev: 1,
	state: { kind: "waiting", on: { kind: "closing" } },
	plan: {
		after: [],
		before: [],
	},
});

describe("a task's lines in an answer", () => {
	it("say what DevHub failed to do for it, why, and when it is tried again; nothing where nothing failed", () => {
		const lines = planLines(
			{
				...task,
				retry: aFailureShown({
					reason: {
						message: "ワークツリーを消せない: Permission denied",
						shown: "ワークツリーを消せない: 権限がありません",
					},
					tries: 2,
					since: now - 60_000,
					at: now,
					next: now + 60_000,
				}),
			},
			now,
		);
		expect(lines).toContain(
			"再試行: 後片付けが 2 回続けて失敗しました。12:01 にまた試します: ワークツリーを消せない: Permission denied",
		);
		expect(planLines(task, now).join("\n")).not.toContain("再試行");
	});
});

describe("a gate past its expected time in an answer", () => {
	const gate = (more: Partial<GateWire>): GateWire =>
		aGateWire({
			id: aGateId(3),
			ref: aNode("g3"),
			state: "open",
			conditions: [{ words: "external 'Bob'", short: "Bob", full: "Bob" }],
			by: "upstream maintainer",
			before: [aMarkedNode("t1")],
			expectAt: now - 3 * 3_600_000,
			...more,
		});
	const plan = (one: GateWire) =>
		planText(
			[
				{
					...task,
					plan: {
						...task.plan,
						after: [
							aPlanNodeWire({
								ref: aNode("g3"),
								short: "Bob",
								words: "gate=3",
							}),
						],
					},
				},
			],
			fakeOf<OrchestratorBoardWire>("OrchestratorBoardWire", {
				plan: { gates: [one] },
				needsAction: [],
			}),
			undefined,
			now,
		);

	it("says that it is past and by when it was expected, in the plan and in its own line", () => {
		const late = gate({ stalled: true });
		expect(plan(late)).toContain(
			`by upstream maintainer (予定 ${whenWords(late.expectAt!, now)}) ⚠ 予定超過`,
		);
		expect(gateLine(late)).toMatch(/ — 予定超過$/u);
	});

	it("says nothing of it while it is not", () => {
		const waiting = gate({ expectAt: now + 3_600_000 });
		expect(plan(waiting)).toContain("gate=3 open");
		expect(plan(waiting)).not.toContain("予定超過");
		expect(gateLine(waiting)).not.toContain("予定超過");
	});
});
