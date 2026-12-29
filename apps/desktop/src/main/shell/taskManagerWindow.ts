/**
 * The Task Manager window.
 *
 * A window of its own, made the way Settings and the Token Manager are
 * (`pageWindow.ts`).
 *
 * Main keeps no timer for it. The page asks for a snapshot while it is
 * visible (`document.visibilityState`, which a minimised or covered window
 * loses), one at a time, about every two seconds; a hidden window costs
 * nothing. What main keeps is its own last reading of the
 * processes, because an end (asked in the window itself, never in a native
 * box) is decided from it and from what the pid is at that moment
 * (`endProcess`), never from what was drawn.
 *
 * Everything else a row can do is the host's: Sleep is the workbench
 * lifecycle's own freeze, Stop is an Agent's stop with its question, and
 * Reveal is a selection like any other, with the main window brought forward.
 */

import { electron } from "../electron.js";
import { answerCalls, pageIpc } from "../pageIpc.js";
import { WINDOW_TITLES, TASK_MANAGER } from "../../model/windowTitles.js";
import {
	TASK_MANAGER_CALLS,
	type RunningProcess,
	sameProcess,
	type TaskReveal,
} from "../../ipc/taskManager.js";
import { type TaskReading, taskSnapshotText } from "../diagnostics/taskTree.js";
import type { AgentId } from "../../model/ids.js";
import { Refusal } from "../../model/refusal.js";
import { PageWindow } from "./pageWindow.js";

export interface TaskManagerHost {
	readonly preloadPath: string;
	/** One reading: `ps`, Electron, tmux and the model, joined. */
	read(): Promise<TaskReading>;
	/** The process a pid is now; undefined when it is none's. */
	processAt(pid: number): Promise<RunningProcess | undefined>;
	stopAgent(agentId: AgentId): void;
	reveal(target: TaskReveal): void;
	/** `process.kill`, injected so a test kills nothing. */
	signal(pid: number): void;
}

let host: TaskManagerHost | undefined;
let last: TaskReading | undefined;

export const taskManagerWindow = new PageWindow({
	page: "task-manager",
	title: WINDOW_TITLES.taskManager,
	label: TASK_MANAGER,
	// Wide enough for a name, a bar and three columns of numbers; tall
	// enough for a few Workspaces open at once.
	width: 760,
	height: 600,
	// Its toolbar whole: the title, the sorts and the copy.
	minWidth: 640,
	minHeight: 320,
	closed: () => {
		last = undefined;
	},
});

export function installTaskManagerWindow(next: TaskManagerHost): void {
	host = next;
	registerIpc();
}

function requireHost(): TaskManagerHost {
	if (!host) {
		throw new Error("the Task Manager was used before it was installed");
	}
	return host;
}

/** Open the Task Manager — or, when it is the window in front, close it. */
export function openTaskManagerWindow(): void {
	taskManagerWindow.toggle(requireHost().preloadPath);
}

/**
 * End the process the person confirmed in the window (its own dialog,
 * `TaskManagerApp`'s `KillQuestion`): SIGTERM, to that one process.
 *
 * The page says which process was confirmed, whole; the table may have been
 * read again since. It is ended only while its pid is still that process,
 * and only if main's last reading offered an end of that same process: it
 * was under DevHub then, and is not one of DevHub's own.
 */
export async function endProcess(confirmed: RunningProcess): Promise<void> {
	const pid = String(confirmed.pid);
	const now = await requireHost().processAt(confirmed.pid);
	if (now === undefined) return;
	if (!sameProcess(now, confirmed)) {
		throw new Refusal(
			`process ${pid} is not the one that was confirmed any more, and was left alone; read the table again and choose from it`,
			`プロセス ${pid} は確認したものから変わっていたため、終了しませんでした。表の今の行から選び直してください。`,
		);
	}
	const offered = last?.endable.get(confirmed.pid);
	if (offered === undefined || !sameProcess(now, offered)) {
		throw new Refusal(
			`process ${pid} is not one the Task Manager may end: it is DevHub's own, or nothing under DevHub`,
			`プロセス ${pid} はここからは終了できません。DevHub 自身のプロセスか、DevHub の下にないプロセスです。`,
		);
	}
	requireHost().signal(confirmed.pid);
}

function registerIpc(): void {
	answerCalls(pageIpc(), TASK_MANAGER_CALLS, {
		snapshot: async () => {
			last = await requireHost().read();
			return last.table;
		},
		stopAgent: (id) => {
			requireHost().stopAgent(id);
		},
		reveal: (target) => {
			requireHost().reveal(target);
		},
		kill: (confirmed) => endProcess(confirmed),
		copy: async () => {
			const { table } = last ?? (await requireHost().read());
			await electron.clipboard.writeText(taskSnapshotText(table));
		},
		close: () => {
			taskManagerWindow.close();
		},
	});
}
