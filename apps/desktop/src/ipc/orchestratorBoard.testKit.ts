/**
 * A board's tasks by who moves them next, for tests that lay out or read one
 * group of them: 回答待ち; held (待機, 未読); the rest, moving.
 */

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

/** The tasks of `board` in `group`, in its order. */
export function tasksIn(
	board: { readonly tasks: readonly TaskWire[] },
	group: TaskGroup,
): readonly TaskWire[] {
	return board.tasks.filter((task) => groupOf(task) === group);
}

/** The tasks of `board` with those of each group named replaced. */
export function regrouped(
	board: { readonly tasks: readonly TaskWire[] },
	groups: Partial<Record<TaskGroup, readonly TaskWire[]>>,
): readonly TaskWire[] {
	return (["answer", "moving", "waiting"] as const).flatMap(
		(group) => groups[group] ?? tasksIn(board, group),
	);
}

/** `board` with `tasks` the ones that wait for the person's answer. */
export const withQuestions = <
	Board extends { readonly tasks: readonly TaskWire[] },
>(
	board: Board,
	tasks: readonly TaskWire[],
): Board => ({ ...board, tasks: regrouped(board, { answer: tasks }) });

/** A whole `TaskWire`: a test names what its case is about. */
export const aTaskWire = (
	over: Pick<TaskWire, "id"> & Partial<TaskWire>,
): TaskWire => ({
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

/** A whole `GateWire`: a test names what its case is about. */
export const aGateWire = (
	over: Pick<GateWire, "id"> & Partial<GateWire>,
): GateWire => ({
	ref: "g3",
	state: "open",
	conditions: [{ words: "external 'Bob'", short: "Bob", full: "Bob" }],
	by: "upstream maintainer",
	after: [],
	before: [],
	...over,
});

/** A whole `PlanNodeWire`: a test names what its case is about. */
export const aPlanNodeWire = (
	over: Partial<PlanNodeWire> = {},
): PlanNodeWire => ({
	ref: "g1",
	kind: "gate",
	satisfied: false,
	short: "#9",
	words: "gate=1",
	...over,
});

/** A whole `TaskAgentWire`: a test names what its case is about. */
export const aTaskAgentWire = (
	over: Pick<TaskAgentWire, "agentId"> & Partial<TaskAgentWire>,
): TaskAgentWire => ({
	live: true,
	name: "a",
	resumable: false,
	...over,
});

/** A whole `TroubleWire`: a test names what its case is about. */
export const aTroubleWire = (
	over: Pick<TroubleWire, "id"> & Partial<TroubleWire>,
): TroubleWire => ({
	blocking: true,
	title: "不具合",
	markdown: "x",
	at: 0,
	origin: "member",
	...over,
});
