/**
 * Claude Code's events about a task beside the turn (`task_started`,
 * `task_progress`, `task_updated`, `task_notification`), read here and nowhere
 * past here, and the one DevHub writes for a workflow a resumed session ran.
 *
 * Read leniently, field by field. They are many and concurrent under a
 * workflow or a crowd of background subagents, each kind of task fills them
 * its own way (a workflow's progress carries objects where a subagent's
 * carries words), and none of them is the conversation: a field in a shape
 * DevHub does not read is a field it does not have.
 *
 * claude 2.1.328 reports a workflow (`task_type: "local_workflow"`) through
 * them too, with `workflow_progress` added: the run's whole list of rows each
 * time, `workflow_phase` ({index, title}) and `workflow_agent` ({index, label,
 * state: start | progress | done | error, phaseIndex, agentId, tokens,
 * toolCalls, durationMs, startedAt, lastProgressAt, lastToolName,
 * lastToolSummary, promptPreview, resultPreview, error, skipped, ...}).
 * `task_started` names it (`workflow_name`, `description`), a `task_progress`
 * without rows carries only the usage so far, and `task_notification` ends it
 * with the final rows.
 */

import type { JsonObject, JsonValue } from "../../../../model/jsonValue.js";
import type {
	WorkflowAgent,
	WorkflowPhase,
} from "../../../../model/conversation.js";
import { SoftFields } from "./fields.js";

export type TaskEventKind =
	| "task_started"
	| "task_progress"
	| "task_updated"
	| "task_notification";

export type BackgroundTaskEnd = "succeeded" | "failed" | "interrupted";

export interface TaskEvent {
	readonly type: "task";
	readonly subtype: TaskEventKind;
	readonly claudeTask: string | undefined;
	readonly toolUseId: string | undefined;
	/** How the task stands, in the CLI's word: a notification's, or what an update changed it to. */
	readonly status: string | undefined;
	/** How it ended, by that word; undefined for one that says no end. */
	readonly end: BackgroundTaskEnd | undefined;
	/** Whether it runs in the background: as it started, or as an update changed it. */
	readonly backgrounded: boolean | undefined;
	readonly description: string | undefined;
	/** What it came to, in the CLI's words; of an update, the error. */
	readonly summary: string | undefined;
	readonly tokens: number | undefined;
	readonly durationMs: number | undefined;
	/** The task is a workflow, by its type or its rows. */
	readonly isWorkflow: boolean;
	readonly workflowName: string | undefined;
	/** A workflow's whole list of rows, when the event carries it. */
	readonly rows:
		| {
				readonly phases: readonly WorkflowPhase[];
				readonly agents: readonly WorkflowAgent[];
		  }
		| undefined;
	/** The event as the CLI wrote it, to be shown folded; nothing is read of it. */
	readonly raw: JsonObject;
}

/** The CLI's kind of a task that is a workflow. */
export const WORKFLOW = "local_workflow";

const soft = new SoftFields(undefined);
const text = (value: JsonValue | undefined) =>
	soft.optionalString(value) || undefined;
const number = (value: JsonValue | undefined) => soft.optionalNumber(value);

export function taskEvent(subtype: TaskEventKind, raw: JsonObject): TaskEvent {
	const updated = subtype === "task_updated";
	// What an update changed is in its `patch`.
	const said = updated ? soft.object(raw.patch) : raw;
	const status =
		updated || subtype === "task_notification" ? text(said.status) : undefined;
	const usage = soft.object(raw.usage);
	const rows = Array.isArray(raw.workflow_progress)
		? (raw.workflow_progress as readonly JsonValue[]).map((each) =>
				soft.object(each),
			)
		: undefined;
	return {
		type: "task",
		subtype,
		claudeTask: text(raw.task_id),
		toolUseId: text(raw.tool_use_id),
		status,
		end: taskEnd(status),
		backgrounded:
			typeof said.is_backgrounded === "boolean"
				? said.is_backgrounded
				: undefined,
		description: text(said.description),
		summary: text(updated ? said.error : said.summary),
		tokens: number(usage.total_tokens),
		durationMs: number(usage.duration_ms),
		isWorkflow: raw.task_type === WORKFLOW || rows !== undefined,
		workflowName: text(raw.workflow_name),
		rows: rows && {
			phases: rows.flatMap(phaseOf),
			agents: rows.flatMap(agentOf),
		},
		raw,
	};
}

function taskEnd(status: string | undefined): BackgroundTaskEnd | undefined {
	switch (status) {
		case "completed":
			return "succeeded";
		case "failed":
			return "failed";
		case "stopped":
		case "killed":
			return "interrupted";
		default:
			return undefined;
	}
}

function phaseOf(row: JsonObject): readonly WorkflowPhase[] {
	const index = number(row.index);
	const title = text(row.title);
	return row.type === "workflow_phase" &&
		index !== undefined &&
		title !== undefined
		? [{ index, title }]
		: [];
}

function agentOf(row: JsonObject): readonly WorkflowAgent[] {
	const index = number(row.index);
	if (row.type !== "workflow_agent" || index === undefined) return [];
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
	return [
		{
			index,
			label: text(row.label) ?? `エージェント ${index}`,
			phase: number(row.phaseIndex),
			state,
			subagentId: text(row.agentId),
			model: text(row.model),
			tokens: number(row.tokens),
			toolCalls: number(row.toolCalls),
			durationMs: number(row.durationMs),
			startedAt,
			lastProgressAt: number(row.lastProgressAt),
			activity: text(row.lastToolSummary) ?? text(row.lastToolName),
			prompt: text(row.promptPreview),
			result: text(row.resultPreview),
			error: text(row.error),
		},
	];
}

/** A workflow a session's Workflow call launched. */
export interface WorkflowLaunch {
	readonly runId: string;
	readonly claudeTask: string;
	readonly toolUseId: string;
}

/**
 * The workflow `record`, a session file's, says was launched: the result of a
 * Workflow call (`toolUseResult` {status: "async_launched", taskType:
 * "local_workflow", runId, taskId}). Undefined for any other record, and for a
 * run whose id cannot name its file.
 */
export function workflowLaunch(record: JsonObject): WorkflowLaunch | undefined {
	const result = soft.object(record.toolUseResult);
	const runId = text(result.runId);
	const taskId = text(result.taskId);
	const toolUseId = soft
		.array(soft.object(record.message).content)
		.map((block) => soft.object(block))
		.filter((block) => block.type === "tool_result")
		.map((block) => text(block.tool_use_id))[0];
	return result.taskType === WORKFLOW &&
		runId !== undefined &&
		/^[\w.-]+$/u.test(runId) &&
		taskId !== undefined &&
		toolUseId !== undefined
		? { runId, claudeTask: taskId, toolUseId }
		: undefined;
}

/**
 * The `task_notification` the live CLI printed when a workflow ended, from
 * the record it keeps of the run (`workflows/<runId>.json`: `workflowName`,
 * `workflowProgress`, `status`, `summary`, `totalTokens`, `durationMs`);
 * undefined for a run that has not ended.
 */
export function workflowEnded(
	task: { readonly claudeTask: string; readonly toolUseId: string },
	record: Readonly<Record<string, unknown>>,
): string | undefined {
	const { status, summary } = record;
	if (typeof status !== "string" || taskEnd(status) === undefined)
		return undefined;
	return JSON.stringify({
		type: "system",
		subtype: "task_notification" satisfies TaskEventKind,
		task_id: task.claudeTask,
		tool_use_id: task.toolUseId,
		task_type: WORKFLOW,
		workflow_name: record["workflowName"],
		description: summary,
		status,
		summary:
			typeof summary === "string"
				? `Dynamic workflow "${summary}" ${status}`
				: undefined,
		usage: {
			total_tokens: record["totalTokens"],
			duration_ms: record["durationMs"],
		},
		workflow_progress: Array.isArray(record["workflowProgress"])
			? record["workflowProgress"]
			: undefined,
	});
}
