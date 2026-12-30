/**
 * What the picker says back: the answers to what main stopped to ask, and
 * what a sheet of it needs while it stands. Ways to open a Workspace are
 * `workspaceOpening.ts`'s.
 */

import type { PendingId } from "../model/conversation.js";
import type { PastSession, PreviewLine } from "../model/pastSession.js";
import { session, agentProfile, pending } from "./takes.js";
import type {
	SessionId,
	AgentId,
	WorkspaceId,
	AgentProfileId,
} from "../model/ids.js";
import type { RequestedLocation } from "../model/location.js";
import type { ImportChoice } from "../model/cookieSites.js";
import type { AppOutcomeWire } from "./appShell.js";
import { call, family, nothing, push, state } from "./calls.js";
import {
	agent,
	listOf,
	oneOf,
	optional,
	place,
	record,
	recordOf,
	type Take,
	type Taken,
	takes,
	text,
	whole,
	workspace,
} from "./takes.js";
import type { EditorSearchEventWire } from "./editorFiles.js";
import type { OpenModal } from "./modals.js";
import { sessionElsewhere } from "./sessions.js";
import type { CheckedTrust } from "../model/trust.js";
import { checkedTrust } from "./trust.js";

/** The button pressed, the row chosen, or the text typed. */
const response: Take<number | string> = (given, what) =>
	typeof given === "string" ? given : whole(given, what);
export type ModalResponse = Taken<typeof response>;

const resumeElsewhere = record({
	/** The folder the list was read for, on its machine: the repository, and the machine. */
	place,
	profileId: agentProfile,
	session: sessionElsewhere,
});
export type ResumeElsewhere = Taken<typeof resumeElsewhere>;

export type WorktreeAnswer = "close" | "delete";

export const PICKER_CALLS = family("picker", {
	/** The modals to draw, newest last (`main/shell/modals.ts`). */
	onModals: state<readonly OpenModal[]>(),
	/** `response`: the answer of a kind that closes with one (`ModalRequest`). */
	closeModal: call<(id: string, response?: ModalResponse) => void>({
		heard: takes(["id", text], ["response", optional(response)]),
	}),
	/**
	 * The wording as the person settled on it. This sends nothing: it lets the
	 * words go, and the Agent's conversation still decides the instant
	 * (`main/agent/conversation/heldRecord.ts`).
	 */
	confirmInjection: call<
		(agentId: AgentId, injectionId: PendingId, text: string) => AppOutcomeWire
	>({
		heard: takes(["agentId", agent], ["injectionId", pending], ["text", text]),
		phone: "acts",
	}),
	/** The Agent keeps running. */
	cancelInjection: call<
		(agentId: AgentId, injectionId: PendingId) => AppOutcomeWire
	>({
		heard: takes(["agentId", agent], ["injectionId", pending]),
		phone: "acts",
	}),
	/**
	 * The page answers a question main asked; it does not decide `--force`. The
	 * third answer, `cancel`, is the sheet's own dismissal and is not sent.
	 */
	answerWorktreeClose: call<
		(workspaceId: WorkspaceId, answer: WorktreeAnswer) => AppOutcomeWire
	>({
		heard: takes(
			["workspaceId", workspace],
			["answer", oneOf("close", "delete")],
		),
		phone: "acts",
	}),
	/**
	 * Answer the trust question (`trust-review`): the keys of the rows that
	 * were on the sheet as the person pressed, and those of them they checked,
	 * each repository or folder with the scope chosen for it; none checked is
	 * Cancel. Main closes the sheet, and asks again what was not on it. A row
	 * it did not ask about, or a parent not above the row, is refused.
	 */
	answerTrust: call<
		(
			sheetId: string,
			shown: readonly string[],
			checked: readonly CheckedTrust[],
		) => void
	>({
		heard: takes(
			["sheetId", text],
			["shown", listOf(text)],
			["checked", listOf(checkedTrust)],
		),
	}),
	/**
	 * Answer the import's sheet (`cookie-import`): the sites whose cookies
	 * and the sites whose passwords to import, and the logins whose password
	 * to replace. Main closes the sheet; what it did not offer is refused.
	 */
	answerCookieImport: call<(importId: string, choice: ImportChoice) => void>({
		heard: takes(
			["importId", text],
			[
				"choice",
				recordOf<ImportChoice>({
					cookies: listOf(text),
					passwords: listOf(text),
					replace: listOf(text),
				}),
			],
		),
	}),
	/**
	 * Stop the lookup a question waits for, and kill what it started. Main bounds
	 * every lookup, so none runs forever; this has the `gh` or `git` child die
	 * when the person stops waiting rather than up to twenty seconds later.
	 *
	 * It needs no identifier: the picker alone starts lookups, and main cancels
	 * the one in flight when a new one arrives. So this is only for where no new
	 * question follows.
	 */
	cancelPickerLookup: call<() => void>({ heard: nothing, phone: "acts" }),
	/**
	 * For `shell/picker/workspaceFiles.ts`: told through `onWorkspaceFiles` under
	 * the page's `id`. A newer list ends the one before.
	 */
	listWorkspaceFiles: call<(workspaceId: WorkspaceId, id: number) => void>({
		heard: takes(["workspaceId", workspace], ["id", whole]),
	}),
	/** The question is gone: the list `id` is stopped. */
	stopWorkspaceFiles: call<(id: number) => void>({
		heard: takes(["id", whole]),
	}),
	onWorkspaceFiles: push<EditorSearchEventWire>(),
	/**
	 * Theme: Preview…'s cursor is on this theme now: wear it, for the moment.
	 * Only while that sheet is open; main ignores it otherwise.
	 */
	previewColorTheme: call<(name: string) => void>({
		heard: takes(["name", text]),
	}),
	/**
	 * `AgentProfiles.missingHere`: their rows of the agent picker cannot be
	 * chosen.
	 */
	missingAgentClis: call<() => Readonly<Record<string, string>>>({
		heard: nothing,
		phone: "reads",
	}),
	/**
	 * The earlier sessions of a profile's CLI that ran in `place`, newest
	 * first, read on its machine: the past-session rows of the agent picker.
	 * Throws the reason (`sessions_unreadable`, or the profile's own refusal)
	 * when they cannot be listed.
	 */
	listAgentSessions: call<
		(
			place: RequestedLocation,
			profileId: AgentProfileId,
		) => readonly PastSession[]
	>({
		heard: takes(["place", place], ["profileId", agentProfile]),
		phone: "reads",
	}),
	previewAgentSession: call<
		(
			place: RequestedLocation,
			profileId: AgentProfileId,
			session: SessionId,
			cwd: string,
		) => readonly PreviewLine[]
	>({
		heard: takes(
			["place", place],
			["profileId", agentProfile],
			["session", session],
			["cwd", text],
		),
		phone: "reads",
	}),
	/**
	 * Resume a listed session that ran in another worktree of the place's
	 * repository, in that worktree, as an Agent's `/resume` does
	 * (`ipc/conversation.ts`).
	 */
	resumeSessionElsewhere: call<(request: ResumeElsewhere) => AppOutcomeWire>({
		heard: takes(["request", resumeElsewhere]),
		phone: "acts",
	}),
});
