/**
 * The edges of the plan a command puts in and takes out: what `task after`,
 * `task before` and `task deps set` do, and what a host is asked about
 * (`beyondHost.ts`).
 */

import {
	isTaskRef,
	type NodeRef,
	type PlanEdge,
	taskRef,
} from "../../../model/plan.js";
import type { TaskId } from "../../../model/orchestrationIds.js";
import type { TellCommand } from "./command.js";

export type EdgesCommand = Extract<
	TellCommand,
	{ verb: "task-after" | "task-before" | "task-deps-set" }
>;

export interface EdgesChange {
	readonly add: readonly PlanEdge[];
	readonly remove: readonly PlanEdge[];
}

/** The tasks `task deps set` names: those whose edges it sets, and what they come after. */
export const tasksOfSets = (
	command: Extract<EdgesCommand, { verb: "task-deps-set" }>,
): readonly TaskId[] => [
	...new Set(command.sets.flatMap((one) => [one.id, ...one.after])),
];

/** `after`: what stands right before a task now. */
export function edgesChange(
	command: EdgesCommand,
	after: (id: TaskId) => readonly NodeRef[],
): EdgesChange {
	if (command.verb !== "task-deps-set") {
		const self = taskRef(command.id);
		const edges = command.refs.map((ref) =>
			command.verb === "task-after"
				? { from: ref, to: self }
				: { from: self, to: ref },
		);
		return command.remove === true
			? { add: [], remove: edges }
			: { add: edges, remove: [] };
	}
	const add: PlanEdge[] = [];
	const remove: PlanEdge[] = [];
	for (const one of command.sets) {
		const to = taskRef(one.id);
		// Its gates stay as they are.
		const now = new Set(after(one.id).filter(isTaskRef));
		const wanted = new Set(one.after.map((id) => taskRef(id)));
		for (const from of now) if (!wanted.has(from)) remove.push({ from, to });
		for (const from of wanted) if (!now.has(from)) add.push({ from, to });
	}
	return { add, remove };
}
