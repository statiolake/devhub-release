import { aFailureShown } from "../../../../model/failedAct.testKit.js";
import { aTaskWire } from "../../../../ipc/orchestratorBoard.testKit.js";
import { anAgentId } from "../../../../model/ids.testKit.js";
import { taskId, type TaskId } from "../../../../model/orchestrationIds.js";
import { expect, it } from "vitest";
import type { TaskWire } from "../../../../ipc/orchestratorBoard.js";
import { dateTime } from "../../../../model/clockTime.js";
import { bothRead } from "../../../../model/refusal.js";
import { type UnreadWait, workflowStepWords } from "../../../../model/wait.js";
import { stepWords, taskDetailLines } from "./task.js";

const task = (id: TaskId): TaskWire =>
	aTaskWire({
		id,
		rev: 1,
		state: { kind: "waiting", on: { kind: "closing" } },
		plan: {
			after: [],
			before: [],
		},
	});

it("says the last verdict on how a task's member waits, where there is one", () => {
	const at = Date.UTC(2026, 0, 5, 10, 12);
	const judged = {
		...task(taskId(1)),
		waitVerdict: { verdict: "progress", agentId: anAgentId("0123456789"), at },
	} as const;
	expect(taskDetailLines(judged, 0)).toContain(
		`待機判定: PROGRESS ${dateTime(at)} (agent=01234567)`,
	);
	expect(taskDetailLines(task(taskId(2)), 0).join("\n")).not.toContain(
		"待機判定",
	);
});

it("names a task's step, or says that it is in none or not decided yet, with why", () => {
	const named = (name: string) => ({ name, when: [] });
	const unread = (on: UnreadWait) =>
		stepWords({ reading: { kind: "notRead" }, unread: on });
	expect(
		stepWords({ reading: { kind: "matched", state: named("Review") } }),
	).toBe("Review");
	expect(stepWords({ reading: { kind: "unmatched" } })).toBe(
		`ステップ未確定（${workflowStepWords({ kind: "unmatched" }, { kind: "github" }, "message")}）`,
	);
	expect(
		stepWords({
			reading: { kind: "ambiguous", candidates: [named("A"), named("B")] },
		}),
	).toContain("複数の工程に当てはまる (A / B)");
	expect(stepWords({ reading: { kind: "notRead" } })).toBe(
		"ステップ未確定（GitHub から読み込み中。読めれば決まるので待つ）",
	);
	const retry: UnreadWait = {
		kind: "retry",
		failed: aFailureShown({
			act: "read",
			reason: bothRead("Bad credentials"),
			tries: 1,
			next: 60_000,
		}),
	};
	expect(unread(retry)).toBe(
		`ステップ未確定（${workflowStepWords({ kind: "notRead" }, retry, "message")}）`,
	);
	expect(unread(retry)).toContain("GitHub から読めない: Bad credentials");
	expect(unread({ kind: "rate_limit", words: "rate limit" })).toBe(
		"ステップ未確定（rate limit。読めれば決まるので待つ）",
	);
});
