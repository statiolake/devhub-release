/**
 * What the Task Manager (`taskManagerWindow.ts`) is shown of DevHub, and what
 * its Stop and its Reveal do in it.
 */

import type { TaskReveal } from "../../ipc/taskManager.js";
import { sidebarOrder, sidebarWorkspaces } from "../../model/sidebarOrder.js";
import type { AgentId } from "../../model/ids.js";
import type { TaskReading } from "../diagnostics/taskTree.js";
import type { CloseQuestions } from "./closeQuestions.js";
import type { KeyboardPlace } from "./keyboardPlace.js";
import type { LateServices } from "./lateServices.js";
import { pageWindows } from "./pageWindow.js";
import type { Projection } from "./projection.js";
import { shellWindow } from "./shellWindow.js";
import { takeTaskReading } from "./taskManagerReading.js";

export interface TaskManagerFeedPorts {
	readonly projection: () => Pick<Projection, "snapshot">;
	readonly services: Pick<LateServices, "terminals">;
	readonly closeQuestions: Pick<CloseQuestions, "closeAgent">;
	readonly keyboard: Pick<KeyboardPlace, "arrive">;
	readonly bringToFront: () => void;
}

export class TaskManagerFeed {
	readonly #ports: TaskManagerFeedPorts;

	constructor(ports: TaskManagerFeedPorts) {
		this.#ports = ports;
	}

	/**
	 * One Task Manager reading (`taskManagerReading.ts`): the model's
	 * Workspaces and Agents in the Sidebar's order, each workbench's phase and
	 * renderer, DevHub's own pages, and this Mac's tmux.
	 */
	read(): Promise<TaskReading> {
		const shell = shellWindow();
		const ordered = sidebarOrder(
			sidebarWorkspaces(this.#ports.projection().snapshot()),
		);
		return takeTaskReading({
			workspaces: () =>
				ordered.map(({ id, label, displayRoot, agents }) => ({
					id,
					label,
					displayRoot,
					agents: agents.map(({ id, name, profile, presentation }) => ({
						id,
						name,
						detail: `${profile.kind} · ${presentation === "gui" ? "GUI" : "terminal"}`,
					})),
				})),
			pages: () => [
				{
					pid: shell.window.webContents.getOSProcessId(),
					name: "ウインドウのページ",
				},
				...pageWindows().flatMap((one) => {
					const pid = one.contents()?.getOSProcessId();
					return pid === undefined ? [] : [{ pid, name: one.label }];
				}),
			],
			pty: async () => this.#ports.services.terminals.localProcesses(),
		});
	}

	/** The Task Manager's Stop: the Agent's own stop, with its question. */
	stopAgent(agentId: AgentId): void {
		void this.#ports.closeQuestions.closeAgent(agentId);
	}

	/** The Task Manager's Reveal: select it, and bring the window forward. */
	reveal(target: TaskReveal): void {
		this.#ports.keyboard.arrive({ type: "select_context", context: target });
		this.#ports.bringToFront();
	}
}
