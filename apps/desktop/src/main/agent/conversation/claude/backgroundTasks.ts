/**
 * What a Claude Code CLI has working beside the turn, and what the turn waits
 * on that could go there. The CLI tells of them on lines of several kinds, in
 * no fixed order.
 */

import {
	isRunning,
	type EntryId,
	type ForegroundTask,
	type RunningTask,
	type RunningTaskKind,
	type StartedWorkState,
} from "../../../../model/conversation.js";
import { sameList } from "../../../../model/sameList.js";
import { foldWorkflow } from "./workflow.js";
import {
	type BackgroundTaskEnd,
	type TaskEvent,
	WORKFLOW,
} from "./taskEvents.js";
import { toolEntryId } from "./toolCalls.js";
import type { ClaudeLine, UserBlock } from "./decode.js";
import type { TranscriptWriter } from "../transcriptWriter.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";

type ListedTask = Extract<
	ClaudeLine,
	{ type: "background_tasks" }
>["tasks"][number];

/** One run of a background task, and how it ended, once the CLI has said. */
interface BackgroundRun {
	readonly task: ListedTask;
	/**
	 * Of one that succeeded or failed the CLI tells the Agent, by a turn it
	 * starts for that when none runs; of one interrupted nobody is told.
	 */
	end: BackgroundTaskEnd | undefined;
}

/** The CLI's kinds of background task (its `task_type`), as DevHub's. */
const TASK_KINDS: ReadonlyMap<string, RunningTaskKind> = new Map([
	["local_bash", "shell"],
	["local_agent", "subagent"],
	[WORKFLOW, "workflow"],
	["remote_agent", "cloud"],
]);

const TEAMMATE_UNSTOPPABLE = "チームメイトはここからは止められません。";

const TASK_ENDED =
	"もう終わっています。結果はこのあとエージェントに渡されます。";

export class BackgroundTasks {
	/**
	 * The subagent call each background task belongs to, by task id: what a
	 * notification that names only the task (not its call) is matched by.
	 */
	private readonly tasks = new Map<string, EntryId>();

	/**
	 * The work the turn waits on that the CLI registered as a task of its own
	 * (docs/agent-gui.md, "Run in Background"), by task id, with its call.
	 */
	private readonly foreground = new Map<string, EntryId>();

	/** The call that spawned each teammate, by the name its messages come from. */
	private readonly teammates = new Map<string, EntryId>();

	/**
	 * The tasks the CLI last said it has working in the background
	 * (`background_tasks_changed`).
	 */
	private background: readonly ListedTask[] = [];

	/**
	 * The runs in the background this CLI has listed, by task id, each until
	 * the Agent has been told of its end (`settle`).
	 */
	private readonly runs = new Map<string, BackgroundRun>();
	/** This CLI says when it has nothing left to do (`session_state`). */
	private saysRest = false;

	constructor(private readonly writer: TranscriptWriter) {}

	spawnedTeammate(name: string, callId: EntryId): void {
		this.teammates.set(name, callId);
	}

	/**
	 * `Transcript.backgroundTasks` after each line: each task the CLI lists, and
	 * each teammate at work that the list does not already name. A subagent that
	 * sits idle is not working, whatever the list says.
	 *
	 * With no turn running (`atRest`), what ended and the Agent has not been told
	 * of is there too (`untold`): the CLI is about to start a turn on it.
	 */
	report(atRest = !this.writer.running): void {
		const tasks: Omit<RunningTask, "startedAt">[] = [];
		const untold = atRest ? this.untold() : [];
		for (const task of [...this.background, ...untold]) {
			// The CLI listing one task twice (seen with many at once) is one task.
			if (tasks.some((each) => each.id === task.claudeTask)) continue;
			const callId = this.tasks.get(task.claudeTask);
			const tool = callId === undefined ? undefined : this.writer.tool(callId);
			if (tool?.spawns?.state === "idle") continue;
			const ended = untold.includes(task);
			tasks.push({
				id: task.claudeTask,
				kind: TASK_KINDS.get(task.taskType) ?? "other",
				title: task.description,
				callId: tool?.id,
				...(ended ? { unstoppable: TASK_ENDED } : {}),
				...(ended ? { ended } : {}),
			});
		}
		for (const [name, callId] of this.teammates) {
			const tool = this.writer.tool(callId);
			if (tool?.spawns?.state !== "running") continue;
			if (tasks.some((task) => task.callId === callId)) continue;
			tasks.push({
				id: `teammate:${name}`,
				kind: "teammate",
				title: tool.spawns.label,
				callId,
				// Only the tasks the CLI lists are documented to take `stop_task`.
				unstoppable: TEAMMATE_UNSTOPPABLE,
			});
		}
		this.writer.backgroundTasks(tasks);
	}

	/**
	 * The background runs that ended by themselves and are not listed any
	 * more. One the CLI only took off its list, with no word of its end, is
	 * not one: seen with nothing following it, ever.
	 */
	private untold(): readonly ListedTask[] {
		return [...this.runs.values()].flatMap((run) =>
			run.end !== undefined &&
			run.end !== "interrupted" &&
			!this.background.some((each) => each.claudeTask === run.task.claudeTask)
				? [run.task]
				: [],
		);
	}

	private listedNow(): ReadonlySet<string> {
		return new Set(this.background.map((each) => each.claudeTask));
	}

	listed(tasks: readonly ListedTask[]): void {
		const before = this.listedNow();
		for (const task of tasks) {
			const known = before.has(task.claudeTask)
				? this.runs.get(task.claudeTask)
				: undefined;
			this.runs.set(task.claudeTask, { task, end: known?.end });
		}
		this.background = tasks;
		this.settle();
	}

	/** How a background run ended, when `line` says so: before or after it leaves the list. */
	ended(line: TaskEvent): void {
		const run =
			line.claudeTask === undefined
				? undefined
				: this.runs.get(line.claudeTask);
		if (run === undefined) return;
		run.end = line.end ?? run.end;
		this.settle();
	}

	/**
	 * Forgets each run no longer listed whose end the Agent will not be told
	 * of here, or has been:
	 *
	 * - one that was stopped, and one that is no activity (`ambient`): the CLI
	 *   starts no turn on it;
	 * - one a subagent still listed started: that subagent is told;
	 * - with a CLI that does not say when it has nothing left to do
	 *   (`saysRest`), any while a turn runs: that turn is taken as the telling,
	 *   as nothing else says when it was. One that does say it settles them
	 *   all at once there (`session_state`).
	 */
	settle(): void {
		const listed = this.listedNow();
		for (const [id, { task, end }] of this.runs) {
			if (listed.has(id)) continue;
			if (
				end === "interrupted" ||
				task.ambient ||
				(task.parent !== undefined && listed.has(task.parent)) ||
				(!this.saysRest && this.writer.running)
			)
				this.runs.delete(id);
		}
	}

	rested(idle: boolean): void {
		this.saysRest = true;
		if (!idle) return;
		const listed = this.listedNow();
		for (const id of [...this.runs.keys()])
			if (!listed.has(id)) this.runs.delete(id);
	}

	/**
	 * `Transcript.foregroundTasks` after each line. A call's result can come
	 * before the task's own end, so the call is read each time rather than trusted
	 * to have said.
	 */
	reportForeground(): void {
		const tasks: ForegroundTask[] = [];
		if (this.writer.running) {
			for (const [id, callId] of this.foreground) {
				if (!isRunning(this.writer.tool(callId))) continue;
				if (this.background.some((each) => each.claudeTask === id)) continue;
				tasks.push({ id, callId });
			}
		}
		const before = this.writer.current.foregroundTasks;
		if (
			sameList(
				before,
				tasks,
				(each, other) => each.id === other.id && each.callId === other.callId,
			)
		)
			return;
		this.writer.emit({ kind: "foreground-tasks", tasks });
	}

	private noteForeground(line: TaskEvent, callId: EntryId): void {
		if (line.claudeTask === undefined) return;
		switch (line.subtype) {
			case "task_started":
				if (line.backgrounded === false)
					this.foreground.set(line.claudeTask, callId);
				else this.foreground.delete(line.claudeTask);
				return;
			case "task_updated":
				if (
					line.backgrounded === true ||
					(line.status !== undefined && line.status !== "running")
				)
					this.foreground.delete(line.claudeTask);
				return;
			case "task_notification":
				this.foreground.delete(line.claudeTask);
				return;
		}
	}

	teammateSaid(block: Extract<UserBlock, { kind: "teammate_message" }>): void {
		if (block.signal === undefined) {
			return this.writer.notice(
				"info",
				NOTICE_WORDS.teammateSaid(block.from, block.text),
				undefined,
			);
		}
		const callId = this.teammates.get(block.from);
		const tool = callId === undefined ? undefined : this.writer.tool(callId);
		if (tool?.spawns === undefined) return;
		const state: StartedWorkState | undefined =
			block.signal.type === "idle_notification"
				? block.signal.failure === undefined
					? "idle"
					: "failed"
				: block.signal.type === "shutdown_approved" ||
					  block.signal.type === "teammate_terminated"
					? "succeeded"
					: undefined;
		if (state !== undefined) this.writer.spawnState(tool, state);
	}

	/**
	 * The call a task id names — a background command's, or a subagent's by
	 * its agent id — once a task event or the call's result has said so.
	 */
	callOf(task: string | undefined): EntryId | null {
		const callId = task === undefined ? undefined : this.tasks.get(task);
		return callId !== undefined && this.writer.tool(callId) !== undefined
			? callId
			: null;
	}

	/** Once: the SendMessage that wakes a subagent again has its task id. */
	bind(task: string, callId: EntryId): void {
		if (!this.tasks.has(task)) this.tasks.set(task, callId);
	}

	/**
	 * From the CLI's `task_*` events or from a notification in the conversation
	 * (all a session file keeps).
	 */
	news(line: TaskEvent): void {
		const bound =
			line.claudeTask === undefined
				? undefined
				: this.tasks.get(line.claudeTask);
		const callId =
			bound ??
			(line.toolUseId !== undefined ? toolEntryId(line.toolUseId) : undefined);
		const tool = callId === undefined ? undefined : this.writer.tool(callId);
		const told = line.summary ?? line.description;
		const state: StartedWorkState =
			line.subtype !== "task_notification"
				? "running"
				: (line.end ?? "unknown");
		// A task no call DevHub drew started (a session file that never named
		// it, a check-in about all of them): only its end is news.
		if (tool === undefined) {
			if (line.subtype !== "task_notification") return;
			return this.writer.notice(
				"info",
				NOTICE_WORDS.backgroundTaskEnded(told ?? ""),
				`background task ${line.status ?? "ended"}`,
				line.raw,
			);
		}
		if (line.claudeTask !== undefined) this.bind(line.claudeTask, tool.id);
		this.noteForeground(line, tool.id);
		const workflow =
			tool.workflow !== undefined || line.isWorkflow
				? foldWorkflow(tool.workflow, line, this.writer.lineAt)
				: undefined;
		if (workflow !== undefined) {
			const background =
				state === "running"
					? { state, summary: undefined }
					: { state, summary: told };
			return this.writer.emit({
				kind: "entry",
				entry: { ...tool, workflow, background },
			});
		}
		if (tool.spawns !== undefined) {
			if (state === tool.spawns.state) return;
			return this.writer.emit({
				kind: "entry",
				entry: { ...tool, spawns: { ...tool.spawns, state } },
			});
		}
		const summary = state === "running" ? undefined : told;
		if (tool.background?.state === state && tool.background.summary === summary)
			return;
		this.writer.emit({
			kind: "entry",
			entry: { ...tool, background: { state, summary } },
		});
	}

	gone(): void {
		this.background = [];
		this.foreground.clear();
		this.runs.clear();
		this.saysRest = false;
	}

	/** The session was left: its calls, and what they started, are not this one's. */
	forget(): void {
		this.tasks.clear();
		this.teammates.clear();
	}
}
