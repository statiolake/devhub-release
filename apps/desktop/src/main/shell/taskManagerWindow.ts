/**
 * The Task Manager window (`docs/task-manager.md`).
 *
 * Main keeps no timer for it: the page asks at its own pace while it is
 * visible. What main keeps is its own last reading of the processes, because an
 * end is decided from it and from what the pid is at that moment
 * (`endProcess`), never from what was drawn.
 */

import { electron } from "../electron.js";
import { answerCalls, pageIpc } from "../pageIpc.js";
import { WINDOW_TITLES, TASK_MANAGER } from "../../model/windowTitles.js";
import {
	TASK_MANAGER_CALLS,
	type RunningProcess,
	sameProcess,
} from "../../ipc/taskManager.js";
import { type TaskReading, taskSnapshotText } from "../diagnostics/taskTree.js";
import { Refusal } from "../../model/refusal.js";
import { PageWindow } from "./pageWindow.js";
import type { TaskManagerFeed } from "./taskManagerFeed.js";
import type { processAt } from "./taskManagerReading.js";

export interface TaskManagerHost {
	readonly preloadPath: string;
	read(): Promise<TaskReading>;
	readonly processAt: typeof processAt;
	readonly stopAgent: TaskManagerFeed["stopAgent"];
	readonly reveal: TaskManagerFeed["reveal"];
	/** `process.kill`; a test kills nothing. */
	signal(pid: number): void;
}

let host: TaskManagerHost | undefined;
let last: TaskReading | undefined;

export const taskManagerWindow = new PageWindow({
	page: "task-manager",
	title: WINDOW_TITLES.taskManager,
	label: TASK_MANAGER,
	// A name, a bar and three columns of numbers; a few Workspaces open at once.
	width: 760,
	height: 600,
	// Its toolbar whole.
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

export function openTaskManagerWindow(): void {
	taskManagerWindow.toggle(requireHost().preloadPath);
}

/**
 * SIGTERM, to the one process the person confirmed. The page says which, whole,
 * since the table may have been read again: it is ended only while its pid is
 * still that process, and only if main's last reading offered an end of it.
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
