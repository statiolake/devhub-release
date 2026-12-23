/**
 * A Workflow call's run, folded from the CLI's task events (`taskEvents.ts`).
 *
 * The CLI's own hosts replace their rows with each list an event carries
 * (`wireProgress: r.workflow_progress`), so this does too. A resumed session
 * has no such events: `history.ts` gives the last one, from the record the
 * CLI keeps of the run.
 */

import type { TaskEvent } from "./taskEvents.js";
import type { WorkflowRun } from "../../../../model/conversation.js";

const EMPTY: WorkflowRun = {
	name: undefined,
	description: undefined,
	state: "running",
	phases: [],
	agents: [],
	summary: undefined,
	tokens: undefined,
	durationMs: undefined,
	startedAt: undefined,
};

/** `run` (undefined before the first event) after one of its task events. */
export function foldWorkflow(
	run: WorkflowRun | undefined,
	event: TaskEvent,
	/** The instant of the event (the adapter's `lineAt`), if anything recorded it. */
	now: number | undefined,
): WorkflowRun {
	const before = run ?? EMPTY;
	const durationMs = event.durationMs ?? before.durationMs;
	const after: WorkflowRun = {
		...before,
		...event.rows,
		tokens: event.tokens ?? before.tokens,
		durationMs,
		startedAt:
			before.startedAt ??
			(durationMs === undefined || now === undefined
				? undefined
				: now - durationMs),
	};
	const name = event.workflowName ?? after.name;
	const description = event.description ?? after.description;
	const summary = event.summary ?? after.summary;
	switch (event.subtype) {
		case "task_started":
			return {
				...after,
				name,
				description,
				startedAt: after.startedAt ?? now,
			};
		case "task_updated":
			return {
				...after,
				description,
				state: event.end ?? after.state,
				summary,
			};
		case "task_notification":
			return {
				...after,
				name,
				description,
				state: event.end ?? "succeeded",
				summary,
			};
		case "task_progress":
			return after;
	}
}
