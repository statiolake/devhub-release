/**
 * What the window is called now (`shellTitle.ts`): on the window, and in the
 * title bar DevHub's own page draws.
 *
 * Every part of the answer is read at the moment it is asked for: the model
 * for the Workspace and the Agent's word, the board for the orchestrator's
 * task. Nothing is cached, so there is no second copy to go stale, and asking
 * more often than necessary costs a string.
 */

import type { WorkspaceRepositories } from "../../model/workspaceRepository.js";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard.js";
import { WINDOW_CALLS } from "../../ipc/window.js";
import type { AppCoordinator } from "../../model/coordinator.js";
import { pagesClosed } from "./lifecycle.js";
import { shellTitleFor } from "./shellTitle.js";
import { shellWindow } from "./shellWindow.js";
import { changed } from "../pageStates.js";

export interface WindowTitlePorts {
	readonly snapshot: () => ReturnType<AppCoordinator["snapshot"]>;
	/** The board last published. */
	readonly board: () => OrchestratorBoardWire | undefined;
	readonly repositories: () => WorkspaceRepositories;
}

export class WindowTitle {
	readonly #ports: WindowTitlePorts;

	constructor(ports: WindowTitlePorts) {
		this.#ports = ports;
	}

	/** Say what this window is, now. */
	refresh(): void {
		// The title is drawn on the window, which is closed with the pages: a
		// GitHub round or an Orchestrator move still under way at the quit
		// publishes after it (`lifecycle.ts`).
		if (pagesClosed()) return;
		const shell = shellWindow();
		if (shell.window.isDestroyed()) return;
		const snapshot = this.#ports.snapshot();
		const title = shellTitleFor({
			selection: snapshot.selection,
			workspaces: snapshot.workspaces,
			// The Editor does not say its file yet (`shellTitle.ts`).
			editorElement: undefined,
			orchestratorWorkspaceId: snapshot.orchestratorWorkspaceId,
			// In the plan order: the title is the first task at work of them
			// (`shellTitle.ts`), so it moves as the board does.
			orchestratorTasks: this.#ports.board()?.tasks,
			repositories: this.#ports.repositories().workspaces,
		});
		// Asked for on every projection; said only when it moved.
		if (shell.window.getTitle() === title) return;
		shell.window.setTitle(title);
		// DevHub's own title bar is drawn by the page, which letters what the
		// window is called and composes no name of its own: its bar and its
		// Mission Control entry cannot disagree.
		changed(WINDOW_CALLS.onWindowTitle);
	}
}
