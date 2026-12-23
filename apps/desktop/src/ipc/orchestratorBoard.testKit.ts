/**
 * A board's tasks by who moves them next, for tests that lay out or read one
 * group of them: 回答待ち; held (待機, 未読); the rest, moving.
 */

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
