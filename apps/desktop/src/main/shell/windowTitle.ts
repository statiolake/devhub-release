/**
 * What the window is called now (`shellTitle.ts`): on the window, and in the
 * title bar DevHub's own page draws, which composes no name of its own.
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
	readonly snapshot: AppCoordinator["snapshot"];
	readonly board: () => OrchestratorBoardWire | undefined;
	readonly repositories: () => WorkspaceRepositories;
}

export class WindowTitle {
	readonly #ports: WindowTitlePorts;

	constructor(ports: WindowTitlePorts) {
		this.#ports = ports;
	}

	refresh(): void {
		// The window is closed with the pages (`lifecycle.ts`): a GitHub round or an
		// Orchestrator move still under way at the quit publishes after it.
		if (pagesClosed()) return;
		const shell = shellWindow();
		if (shell.window.isDestroyed()) return;
		const snapshot = this.#ports.snapshot();
		const title = shellTitleFor({
			selection: snapshot.selection,
			workspaces: snapshot.workspaces,
			editorElement: undefined,
			orchestratorWorkspaceId: snapshot.orchestratorWorkspaceId,
			orchestratorTasks: this.#ports.board()?.tasks,
			repositories: this.#ports.repositories().workspaces,
		});
		if (shell.window.getTitle() === title) return;
		shell.window.setTitle(title);
		changed(WINDOW_CALLS.onWindowTitle);
	}
}
