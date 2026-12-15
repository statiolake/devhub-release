/**
 * A Workflow call's run, folded from the CLI's task events.
 *
 * claude 2.1.328 reports a workflow (`task_type: "local_workflow"`) through
 * the task events every background task has, with `workflow_progress` added:
 * the run's whole list of rows each time, `workflow_phase` ({index, title})
 * and `workflow_agent` ({index, label, state: start | progress | done |
 * error, phaseIndex, agentId, tokens, toolCalls, durationMs, startedAt,
 * lastProgressAt, lastToolName, lastToolSummary, promptPreview,
 * resultPreview, error, skipped, ...}). Its own hosts replace their rows
 * with each list (`wireProgress: r.workflow_progress`), so this does too.
 * `task_started` names it (`workflow_name`, `description`), a
 * `task_progress` without rows carries only the usage so far, and
 * `task_notification` ends it with the final rows. A resumed session has
 * none of these: the CLI keeps the final run in
 * `<session>/workflows/<runId>.json` (`workflowProgress`, `status`,
 * `summary`, `totalTokens`, `durationMs`), which `resume.ts` turns into the
 * same `task_notification`.
 *
 * Every field is read leniently: a row or field in a shape this does not
 * know is one it does not have, and the run goes on being drawn.
 */

import type {
	JsonValue,
	WorkflowAgent,
	WorkflowPhase,
	WorkflowRun,
} from "../../../../model/conversation.js";

type JsonObject = { readonly [key: string]: JsonValue };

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

/** Whether a task event is about a workflow. */
export function isWorkflowEvent(raw: JsonObject): boolean {
	return (
		raw.task_type === "local_workflow" || Array.isArray(raw.workflow_progress)
	);
}

/** `run` (undefined before the first event) after one of its task events. */
export function foldWorkflow(
	run: WorkflowRun | undefined,
	subtype: string,
	raw: JsonObject,
	/** The instant of the event (the adapter's `lineAt`), if anything recorded it. */
	now: number | undefined,
): WorkflowRun {
	const before = run ?? EMPTY;
	const usage = object(raw.usage);
	const tokens = number(usage?.total_tokens) ?? before.tokens;
	const durationMs = number(usage?.duration_ms) ?? before.durationMs;
	const rows = Array.isArray(raw.workflow_progress)
		? raw.workflow_progress.flatMap((each) => {
				const row = object(each);
				return row === undefined ? [] : [row];
			})
		: undefined;
	const phases =
		rows === undefined
			? before.phases
			: rows.flatMap((row): WorkflowPhase[] => {
					const index = number(row.index);
					const title = string(row.title);
					return row.type === "workflow_phase" &&
						index !== undefined &&
						title !== undefined
						? [{ index, title }]
						: [];
				});
	const agents =
		rows === undefined
			? before.agents
			: rows.flatMap((row) => {
					const agent = agentOf(row);
					return agent === undefined ? [] : [agent];
				});
	const after: WorkflowRun = {
		...before,
		phases,
		agents,
		tokens,
		durationMs,
		startedAt:
			before.startedAt ??
			(durationMs === undefined || now === undefined
				? undefined
				: now - durationMs),
	};
	switch (subtype) {
		case "task_started":
			return {
				...after,
				name: string(raw.workflow_name) ?? after.name,
				description: string(raw.description) ?? after.description,
				startedAt: after.startedAt ?? now,
			};
		case "task_updated": {
			const patch = object(raw.patch);
			const status = string(patch?.status);
			const ended = endState(status);
			return {
				...after,
				description: string(patch?.description) ?? after.description,
				state: ended ?? after.state,
				summary: string(patch?.error) ?? after.summary,
			};
		}
		case "task_notification":
			return {
				...after,
				name: string(raw.workflow_name) ?? after.name,
				description: string(raw.description) ?? after.description,
				state: endState(string(raw.status)) ?? "completed",
				summary: string(raw.summary) ?? after.summary,
			};
		default:
			return after;
	}
}

function endState(
	status: string | undefined,
): WorkflowRun["state"] | undefined {
	switch (status) {
		case "completed":
			return "completed";
		case "failed":
			return "failed";
		case "stopped":
		case "killed":
			return "stopped";
		default:
			return undefined;
	}
}

function agentOf(row: JsonObject): WorkflowAgent | undefined {
	if (row.type !== "workflow_agent") return undefined;
	const index = number(row.index);
	if (index === undefined) return undefined;
	const startedAt = number(row.startedAt);
	const state: WorkflowAgent["state"] =
		row.skipped === true
			? "skipped"
			: row.state === "done"
				? "done"
				: row.state === "error"
					? "failed"
					: startedAt === undefined
						? "queued"
						: "running";
	return {
		index,
		label: string(row.label) ?? `エージェント ${index}`,
		phase: number(row.phaseIndex),
		state,
		agentId: string(row.agentId),
		model: string(row.model),
		tokens: number(row.tokens),
		toolCalls: number(row.toolCalls),
		durationMs: number(row.durationMs),
		startedAt,
		lastProgressAt: number(row.lastProgressAt),
		activity: string(row.lastToolSummary) ?? string(row.lastToolName),
		prompt: string(row.promptPreview),
		result: string(row.resultPreview),
		error: string(row.error),
	};
}

function object(value: JsonValue | undefined): JsonObject | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as JsonObject)
		: undefined;
}

function string(value: JsonValue | undefined): string | undefined {
	return typeof value === "string" && value !== "" ? value : undefined;
}

function number(value: JsonValue | undefined): number | undefined {
	return typeof value === "number" && Number.isFinite(value)
		? value
		: undefined;
}
