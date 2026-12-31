import { PICKER_CALLS } from "../../ipc/picker.js";

import { answerCalls, type PageAnswers } from "../pageIpc.js";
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

export interface PickerCallParts {
	readonly projection: Projection;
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
	ipc: PageAnswers,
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
		closeModal: (id, answer) => {
			shellWindow().modals.closeModal(id, answer);
		},
		// Refused with words when the message is no longer there: an Agent that ended
		// while its sheet stood is exactly the case a silent success would hide. The
		// snapshot goes back, since what the Agent's row says of its queue changed.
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
			// A message already gone is no failure: closing the sheet is what the person
			// asked for.
			return projection.done();
		},
		answerWorktreeClose: async (workspaceId, answer) => {
			return await closeQuestions.answerWorktreeClose(workspaceId, answer);
		},
		answerTrust: (sheetId, shown, checked) => {
			trustSheet.answer(sheetId, shown, checked);
		},
		answerCookieImport: (importId, choice) => {
			browserImport.answerCookieImport(importId, choice);
		},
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
		previewColorTheme: (name) => {
			windowLook.themePreview.preview(name);
		},
		missingAgentClis: () => agentProfiles.missingHere(),
		listAgentSessions: (place, profileId) =>
			pastSessions.listed(place, profileId),
		previewAgentSession: (place, profileId, sessionId, cwd) =>
			pastSessions.preview(place, profileId, sessionId, cwd),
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
