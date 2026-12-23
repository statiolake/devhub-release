/**
 * What the picker page asks, the sheets over the window (`modals.ts`): one
 * closed, its answer to what main asked with it, and what its rows are filled
 * with.
 */

import { PICKER_CALLS } from "../../ipc/picker.js";


import { type PageIpc, answerCalls } from "../pageIpc.js";
import type { AgentProfiles } from "./agentProfiles.js";
import type { BrowserImport } from "./browserImport.js";
import type { CloseQuestions } from "./closeQuestions.js";
import { workspaceFailure } from "../../model/failure.js";
import type { LateServices } from "./lateServices.js";
import type { PastSessions } from "./pastSessions.js";
import type { PickerLookups } from "./pickerLookups.js";
import type { Projection } from "./projection.js";
import { shellWindow } from "./shellWindow.js";
import type { TrustSheet } from "./trustSheet.js";
import type { WindowLook } from "./windowLook.js";
import type { WorkspaceFiles } from "./workspaceFiles.js";
import type { WorktreeResume } from "./worktreeResume.js";

/** What the sheets' answers are for. */
export interface PickerCallParts {
	readonly projection: Projection;
	/** The Agents a reviewed message goes to. */
	readonly services: LateServices;
	readonly closeQuestions: CloseQuestions;
	readonly trustSheet: TrustSheet;
	readonly browserImport: BrowserImport;
	readonly pickerLookups: PickerLookups;
	readonly windowLook: WindowLook;
	readonly agentProfiles: Pick<AgentProfiles, "missingHere">;
	readonly pastSessions: PastSessions;
	readonly workspaceFiles: WorkspaceFiles;
	readonly worktreeResume: WorktreeResume;
}

export function answerPickerCalls(
	ipc: Pick<PageIpc, "handle" | "on">,
	parts: PickerCallParts,
): void {
	const {
		projection,
		services,
		closeQuestions,
		trustSheet,
		browserImport,
		pickerLookups,
		windowLook,
		agentProfiles,
		pastSessions,
		workspaceFiles,
		worktreeResume,
	} = parts;
	answerCalls(ipc, PICKER_CALLS, {
		onModals: () => shellWindow().modals.shown(),
		closeModal: (id, response) => {
			shellWindow().modals.closeModal(id, response);
		},
		// The two ends of a reviewed message. Both hand the snapshot back, because
		// both change what the Agent's row says about its queue, and both refuse
		// with words when the intent is no longer there — an Agent that ended
		// while its sheet stood is exactly the case a silent success would hide.
		confirmInjection: async (agentId, injectionId, text) => {
			if (
				!(await services.agents.adapter.confirmInjection(
					agentId,
					injectionId,
					text,
				))
			) {
				throw workspaceFailure(
					"そのメッセージはもう待機していません — 送信先のエージェントが閉じられました。",
				);
			}
			return projection.done();
		},
		cancelInjection: async (agentId, injectionId) => {
			await services.agents.adapter.cancelInjection(agentId, injectionId);
			// Cancelling something already gone is not a failure: the sheet is
			// being closed and closing it is what the person asked for.
			return projection.done();
		},
		// The answer to the three-way worktree question main asked. The page
		// says which of the two answers it was told; `--force` is main's, and
		// so is what "delete" means. "Cancel" is the sheet dismissing itself
		// and never arrives here.
		answerWorktreeClose: async (workspaceId, answer) => {
			return await closeQuestions.answerWorktreeClose(workspaceId, answer);
		},
		// The trust question's answer: the rows shown, and those checked. Anything that
		// does not match the sheet that is up throws, and is that page's failure.
		answerTrust: (sheetId, shown, checked) => {
			trustSheet.answer(sheetId, shown, checked);
		},
		answerCookieImport: (importId, choice) => {
			browserImport.answerCookieImport(importId, choice);
		},
		// Escape, or the sheet going away. There is one lookup at a time, so
		// there is nothing to identify: this ends the one that is running, and
		// the `git` child dies with it rather than at the deadline.
		cancelPickerLookup: () => {
			pickerLookups.cancel();
			return Promise.resolve();
		},
		listWorkspaceFiles: (workspaceId, id) => {
			workspaceFiles.list(workspaceId, id);
		},
		stopWorkspaceFiles: (id) => {
			workspaceFiles.stop(id);
		},
		// Theme: Preview…'s cursor moved; ignored unless that sheet is open.
		previewColorTheme: (name) => {
			windowLook.themePreview.preview(name);
		},
		missingAgentClis: () => agentProfiles.missingHere(),
		// The agent picker's past sessions: the ones that ran in the place.
		listAgentSessions: (place, profileId) =>
			pastSessions.listed(place, profileId),
		previewAgentSession: (place, profileId, session, cwd) =>
			pastSessions.preview(place, profileId, session, cwd),
		resumeSessionElsewhere: async (request) => {
			return (
				(await worktreeResume.resumeElsewhereAnswered(request)) ?? {
					kind: "noop",
					snapshot: projection.shown(),
				}
			);
		},
	});
}
