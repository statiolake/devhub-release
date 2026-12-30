/**
 * The edges of the plan a command puts in and takes out: what `task after`,
 * `task before` and `task deps set` do, and what a host is asked about
 * (`beyondHost.ts`).
 */

import {
	isTaskRef,
	type NodeRef,
	type PlanEdge,
	nodeKey,
} from "../../../model/plan.js";
import type { TaskNumber } from "../../../model/orchestrationNumbers.js";
import type { TypedNode } from "../../../model/tellArguments.js";
import type { TellCommand } from "./command.js";
import { isOneOf } from "../../../model/oneOf.js";

const EDGES_VERBS = ["task-after", "task-before", "task-deps-set"] as const;

export type EdgesCommand = Extract<
	TellCommand,
	{ verb: (typeof EDGES_VERBS)[number] }
>;

export function setsEdges(command: TellCommand): command is EdgesCommand {
	return isOneOf(EDGES_VERBS, command.verb);
}

export interface EdgesChange {
	readonly add: readonly PlanEdge[];
	readonly remove: readonly PlanEdge[];
}

/** Those whose edges it sets, and what they come after. */
export const tasksOfSets = (
	command: Extract<EdgesCommand, { verb: "task-deps-set" }>,
): readonly TaskNumber[] => [
	...new Set(command.sets.flatMap((one) => [one.id, ...one.after])),
];

/** The nodes a command names, as the plan has them now. */
export interface EdgesPlace {
	/** Refused where there is none. */
	node(typed: TypedNode): NodeRef;
	/** What stands right before a node. */
	after(ref: NodeRef): readonly NodeRef[];
}

export function edgesChange(
	command: EdgesCommand,
	{ node, after }: EdgesPlace,
): EdgesChange {
	const taskNode = (number: TaskNumber) => node({ kind: "task", number });
	if (command.verb !== "task-deps-set") {
		const self = taskNode(command.id);
		const edges = command.refs.map((typed) =>
			command.verb === "task-after"
				? { from: node(typed), to: self }
				: { from: self, to: node(typed) },
		);
		return command.remove === true
			? { add: [], remove: edges }
			: { add: edges, remove: [] };
	}
	const add: PlanEdge[] = [];
	const remove: PlanEdge[] = [];
	for (const one of command.sets) {
		const to = taskNode(one.id);
		// Its gates stay as they are.
		const now = after(to).filter(isTaskRef);
		const wanted = one.after.map(taskNode);
		const lacks = (all: readonly NodeRef[], ref: NodeRef) =>
			!all.some((each) => nodeKey(each) === nodeKey(ref));
		for (const from of now) if (lacks(wanted, from)) remove.push({ from, to });
		for (const from of wanted) if (lacks(now, from)) add.push({ from, to });
	}
	return { add, remove };
}
