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
import { sessionWorktree } from "./sessions.js";
import type { CheckedTrust } from "../model/trust.js";
import { checkedTrust } from "./trust.js";

/** The button pressed, the row chosen, or the text typed. */
const response: Take<number | string> = (given, what) =>
	typeof given === "string" ? given : whole(given, what);

/** An earlier session to go on with in the worktree it ran in. */
const resumeElsewhere = record({
	/** The folder the list was read for, on its machine: the repository, and the machine. */
	place,
	profileId: agentProfile,
	session,
	worktree: sessionWorktree,
	/** Where the CLI said it ran. */
	cwd: optional(text),
});
export type ResumeElsewhere = Taken<typeof resumeElsewhere>;

/** The person's answer about a closing worktree: close its Workspace, or delete the worktree too. */
export type WorktreeAnswer = "close" | "delete";

export const PICKER_CALLS = family("picker", {
	/**
	 * The modals to draw, newest last: every one that is open, but one
	 * question at a time (`main/shell/modals.ts`).
	 */
	onModals: state<readonly OpenModal[]>(),
	/**
	 * Take one modal off screen.
	 *
	 * `response` is the button a workbench's own question was answered with;
	 * every other modal has nothing to answer and passes nothing.
	 */
	closeModal: call<(id: string, response?: number | string) => void>({
		heard: takes(["id", text], ["response", optional(response)]),
	}),
	/**
	 * The wording, as the person settled on it. Nothing is sent by this call.
	 *
	 * Confirming only lets the words go; the Agent's conversation still decides
	 * the instant. See `main/agent/conversation/heldRecord.ts`.
	 */
	confirmInjection: call<
		(agentId: AgentId, injectionId: PendingId, text: string) => AppOutcomeWire
	>({
		heard: takes(["agentId", agent], ["injectionId", pending], ["text", text]),
		phone: "acts",
	}),
	/** Drop the intent without sending it. The agent keeps running. */
	cancelInjection: call<
		(agentId: AgentId, injectionId: PendingId) => AppOutcomeWire
	>({
		heard: takes(["agentId", agent], ["injectionId", pending]),
		phone: "acts",
	}),
	/**
	 * Answer the three-way question about a worktree main is closing.
	 *
	 * The page answers a question main asked; it does not decide `--force`.
	 * `cancel` is the third answer and is the sheet's own dismissal, so it is
	 * not sent.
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
	 * Stop the lookup a question is waiting for, and kill what it started.
	 *
	 * Any of them — which clones a repository has, which folders a clone could
	 * go into — because they are the same kind of thing and main bounds them all
	 * the same way. It is named for the picker rather than for any one of them
	 * so that the next question with something slow behind it does not arrive
	 * with a second way to say stop.
	 *
	 * On this bridge and on no other, because the picker is the only page that
	 * can start one: a lookup begins when a question is asked and there is never
	 * a second one in flight, so it needs no identifier — "the one that is
	 * running" is the whole of what there is to name.
	 *
	 * This exists because a deadline alone is not an answer to Escape. Main
	 * already bounds the lookup, so nothing runs forever either way; what this
	 * adds is that the `gh` or `git` child dies *when the person stops waiting*
	 * rather than up to twenty seconds later, which is the difference between a
	 * sheet that has let go and one that is still quietly holding on.
	 *
	 * Asking again is how "typing a new query" cancels the old lookup — main
	 * cancels whatever is in flight when a new lookup arrives — so the page only
	 * has to say this for the case where no new question follows.
	 */
	cancelPickerLookup: call<() => void>({ heard: nothing, phone: "acts" }),
	/**
	 * List a Workspace's files, for a question that offers them
	 * (`QuickPickRequestWire.files`): the Editor's own search, told through
	 * `onWorkspaceFiles` under the page's `id`. A newer list ends the one
	 * before.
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
	 * The profiles whose command is not on this machine, by id, each with why
	 * and how to get it (`AgentProfiles.missingHere`): their rows of the agent
	 * picker cannot be chosen.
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
	/** The last exchanges of one listed session, read on demand. */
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
	 * repository, in that worktree: its Workspace opened or focused (the
	 * worktree made again on its branch when it is gone) and an Agent of the
	 * profile started there on the session.
	 */
	resumeSessionElsewhere: call<(request: ResumeElsewhere) => AppOutcomeWire>({
		heard: takes(["request", resumeElsewhere]),
		phone: "acts",
	}),
});
