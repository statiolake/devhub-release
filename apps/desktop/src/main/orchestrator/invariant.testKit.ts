/** What the invariant is read off (`readInvariant`), where a test does not say. */

import { itemAt } from "../../model/github.testKit.js";
import { cardTreeOf } from "../../model/cardTree.js";
import { NOW } from "../../model/taskMoment.testKit.js";
import type { WorkflowReading } from "../../model/projectWorkflow.js";
import type { Task } from "../../model/tasks.js";
import type { InvariantInput } from "./invariant.js";
import type { CardsReading, TaskWorkflow } from "./taskCards.js";

/** A task's cards by its links alone, in no workflow, with `over`. */
export function cardsRead(
	task: Task,
	over: Partial<CardsReading> = {},
): CardsReading {
	return {
		tree: cardTreeOf(task),
		classes: new Map(),
		state: { kind: "workable" },
		orphans: [],
		workflow: undefined,
		...over,
	};
}

/** Its place in its Project's workflow: `reading`, as its Issue stands in lane Todo. */
export function inWorkflow(reading: WorkflowReading): TaskWorkflow {
	return {
		project: "acme/7",
		reading,
		facts: {},
		states: [],
		issue: itemAt("https://github.com/acme/app/issues/123"),
		signature: "",
		onProject: true,
		placement: { lane: "Todo", assignees: [] },
		approved: () => undefined,
	};
}

/** Everything read, nobody at work, nothing planned. */
export const NOTHING: Omit<InvariantInput, "items" | "agents" | "tasks"> = {
	escalated: new Set(),
	pullOf: () => undefined,
	tokenOf: () => "api",
	cardsOf: (task) => cardsRead(task),
	cardsReady: true,
	plan: NOW.plan,
	planNeeds: [],
	starting: new Map(),
	working: () => false,
	entering: () => false,
};
