/**
 * A board's tasks by who moves them next, for tests that lay out or read one
 * group of them: 回答待ち; held (待機, 未読); the rest, moving.
 */

import { gateRef } from "../model/plan.js";
import { aNode, markOf, numberOf } from "../model/ids.testKit.js";
import type { TroubleWire } from "./orchestratorBoard.js";
import type { TaskAgentWire } from "./orchestratorBoard.js";
import type { PlanNodeWire } from "./orchestratorBoard.js";
import type { GateWire } from "./orchestratorBoard.js";
import type { TaskWire } from "./orchestratorBoard.js";

export type TaskGroup = "answer" | "moving" | "waiting";

const groupOf = (task: TaskWire): TaskGroup => {
	switch (task.state.kind) {
		case "answer":
			return "answer";
		case "waiting":
		case "unread":
			return "waiting";
		default:
			return "moving";
	}
};

export function tasksIn(
	board: { readonly tasks: readonly TaskWire[] },
	group: TaskGroup,
): readonly TaskWire[] {
	return board.tasks.filter((task) => groupOf(task) === group);
}

export function regrouped(
	board: { readonly tasks: readonly TaskWire[] },
	groups: Partial<Record<TaskGroup, readonly TaskWire[]>>,
): readonly TaskWire[] {
	return (["answer", "moving", "waiting"] as const).flatMap(
		(group) => groups[group] ?? tasksIn(board, group),
	);
}

export const withQuestions = <
	Board extends { readonly tasks: readonly TaskWire[] },
>(
	board: Board,
	tasks: readonly TaskWire[],
): Board => ({ ...board, tasks: regrouped(board, { answer: tasks }) });

export const aTaskWire = (
	over: Pick<TaskWire, "id"> & Partial<TaskWire>,
): TaskWire => ({
	number: numberOf(over.id),
	state: { kind: "waiting", on: { kind: "closing" } },
	plan: { after: [], before: [] },
	agents: [],
	escalations: [],
	title: "移行",
	rev: 1,
	createdAt: 0,
	updatedAt: 0,
	...over,
});

export const aGateWire = (
	over: Pick<GateWire, "id"> & Partial<GateWire>,
): GateWire => ({
	ref: gateRef(over.id),
	number: numberOf(over.id),
	state: "open",
	conditions: [{ words: "external 'Bob'", short: "Bob", full: "Bob" }],
	by: "upstream maintainer",
	after: [],
	before: [],
	...over,
});

export const aPlanNodeWire = (
	over: Partial<PlanNodeWire> = {},
): PlanNodeWire => ({
	ref: aNode("g1"),
	mark: markOf(over.ref ?? aNode("g1")),
	satisfied: false,
	short: "#9",
	words: "gate=1",
	...over,
});

export const aTaskAgentWire = (
	over: Pick<TaskAgentWire, "agentId"> & Partial<TaskAgentWire>,
): TaskAgentWire => ({
	live: true,
	name: "a",
	resumable: false,
	...over,
});

export const aTroubleWire = (
	over: Pick<TroubleWire, "id"> & Partial<TroubleWire>,
): TroubleWire => ({
	number: numberOf(over.id),
	blocking: true,
	title: "不具合",
	markdown: "x",
	at: 0,
	origin: "member",
	...over,
});
