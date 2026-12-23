/**
 * The edges of the plan a command puts in and takes out: what `task after`,
 * `task before` and `task deps set` do, and what a host is asked about
 * (`beyondHost.ts`).
 */

import {
	isTaskRef,
	parseNodeRef,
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

/** `after`: what stands right before a task now. */
export function edgesChange(
	command: EdgesCommand,
	after: (id: TaskId) => readonly { readonly ref: string }[],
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
		const now = new Set(
			after(one.id).flatMap(({ ref: text }) => {
				const ref = parseNodeRef(text);
				return ref !== undefined && isTaskRef(ref) ? [ref] : [];
			}),
		);
		const wanted = new Set(one.after.map((id) => taskRef(id)));
		for (const from of now) if (!wanted.has(from)) remove.push({ from, to });
		for (const from of wanted) if (!now.has(from)) add.push({ from, to });
	}
	return { add, remove };
}
