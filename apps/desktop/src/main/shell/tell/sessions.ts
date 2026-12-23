/**
 * Past sessions as the command line reaches them (`devhub --tell agent
 * sessions`, `agent resume`): listed, gone on with where nothing is selected
 * or shown, and what was said of one while it ran.
 */

import type { MachineId } from "../../../model/machineId.js";
import { requestedOnMachine } from "../../../model/location.js";
import { type FolderOpens } from "../folderOpens.js";
import { openWorkspace } from "../openNamed.js";
import { requestedLocation } from "../../../model/intents.js";
import { isFollowedKind } from "../../../model/agentProfile.js";
import type { SessionId, AgentId } from "../../../model/ids.js";
import { sessionNameOf } from "../../../model/sessionNames.js";
import type { PastSession } from "../../agent/conversation/sessionReading.js";
import type { StartModel } from "../../../model/agentModel.js";
import type { SessionContext } from "../../orchestrator/sessionContext.js";
import type { AppModel } from "../../../model/appModel.js";
import { noSuchProfile, type AgentProfiles } from "../agentProfiles.js";
import type { SavedState } from "../savedState.js";
import type { SessionMetaKeeper } from "../sessionMetaKeeper.js";
import type { WorktreeResume } from "../worktreeResume.js";
import type { PastSessions } from "../pastSessions.js";

export interface TellSessionsParts {
	readonly model: () => AppModel;
	readonly profiles: Pick<AgentProfiles, "configured">;
	/** What the CLIs keep of the sessions that ran in a folder. */
	readonly past: Pick<PastSessions, "listed" | "kept">;
	readonly meta: Pick<SessionMetaKeeper, "known" | "set">;
	readonly saved: Pick<SavedState, "current">;
	readonly folderOpens: Pick<FolderOpens, "ask">;
	/** How a session is gone on with. */
	readonly goOn: Pick<WorktreeResume, "resumeUnfocused">;
}

export interface TellSessions {
	/** The agent picker's earlier sessions of a profile, for a Workspace. */
	pastSessions(
		workspaceId: string,
		profileId: string,
	): Promise<readonly PastSession[]>;
	/**
	 * Go on with one in a new GUI Agent, as the picker does: here, or in its
	 * own worktree (opened, or checked out again). Answers the new Agent's id.
	 */
	resumeSession(
		workspaceId: string,
		profileId: string,
		session: PastSession,
		/** Absent: the model the session ran on, else the profile's. */
		model?: StartModel,
		/** As `createAgent`'s. */
		context?: SessionContext,
	): Promise<AgentId>;
	/**
	 * The agent picker's listing for `folder` on `machine`, whether or not a
	 * Workspace has it open (`here`), or every folder's sessions as the CLIs
	 * keep them, newest first and bounded by each listing (`everywhere`).
	 */
	pastSessionsIn(
		folder: string,
		machine: MachineId,
		profileId: string,
		scope: "here" | "everywhere",
	): Promise<readonly PastSession[]>;
	/**
	 * Whether `profileId`'s CLI still keeps `session`, which ran in `folder`
	 * on `machine`: asked of the CLI's store by the id (`sessionPresent`),
	 * whatever a listing of the newest would show.
	 */
	sessionPresent(
		folder: string,
		machine: MachineId,
		profileId: string,
		session: SessionId,
	): Promise<boolean>;
	/**
	 * What DevHub keeps of `session` of `profileId`'s CLI
	 * (`session-meta.json`, and the open Agent running it now, if one is).
	 */
	knownSession(
		profileId: string,
		session: SessionId,
	): {
		readonly meta?: Readonly<Record<string, string>>;
		readonly managed?: boolean;
		readonly model?: string;
		readonly liveAgentId?: string;
	};
	/**
	 * Go on with one in `folder`, opened as a Workspace if it is not open —
	 * in the Sidebar, unselected, nothing focused — or, for a session of
	 * another worktree (`session.worktree`), in that worktree of the clone at
	 * `folder`, opened or checked out again as the picker does.
	 */
	resumeSessionIn(
		folder: string,
		machine: MachineId,
		profileId: string,
		session: PastSession,
		/** As `resumeSession`'s. */
		model?: StartModel,
		/** As `createAgent`'s. */
		context?: SessionContext,
	): Promise<AgentId>;
	/**
	 * Set (or, with undefined, remove) one pair of a session no agent runs
	 * now, checked as an agent's are (`model/sessionMeta.ts`); answers its
	 * pairs. Refused for a session an agent runs: that is `agent meta`'s.
	 */
	setSessionMeta(
		profileId: string,
		session: SessionId,
		key: string,
		value: string | undefined,
	): Promise<Readonly<Record<string, string>>>;
}

export function tellSessions(parts: TellSessionsParts): TellSessions {
	return {
		pastSessions: async (workspaceId, profileId) =>
			parts.past.listed(
				openWorkspace(parts.model(), workspaceId).location,
				profileId,
			),
		// For a folder no workspace need have open.
		pastSessionsIn: (folder, machine, profileId, scope) =>
			parts.past.listed(requestedOnMachine(machine, folder), profileId, scope),
		resumeSession: (workspaceId, profileId, session, model, context) =>
			parts.goOn.resumeUnfocused(
				openWorkspace(parts.model(), workspaceId).location,
				() => Promise.resolve(openWorkspace(parts.model(), workspaceId).id),
				profileId,
				session,
				model,
				context,
			),
		resumeSessionIn: (folder, machine, profileId, session, model, context) =>
			parts.goOn.resumeUnfocused(
				requestedOnMachine(machine, folder),
				// An Agent asking, not a person: the folder in the Sidebar,
				// nothing selected, shown or focused (as `workspace open`).
				async () =>
					(
						await parts.folderOpens.ask({
							location: requestedLocation(requestedOnMachine(machine, folder)),
							to: "nowhere",
							by: {},
						})
					).opened,
				profileId,
				session,
				model,
				context,
			),
		sessionPresent: (folder, machine, profileId, session) =>
			parts.past.kept(folder, machine, profileId, session),
		knownSession: (profileId, session) => {
			const kind = parts.profiles.configured(profileId)?.kind;
			return (
				(isFollowedKind(kind)
					? parts.meta.known(kind).get(session)
					: undefined) ?? {}
			);
		},
		setSessionMeta: (profileId, session, key, value) => {
			const kind = parts.profiles.configured(profileId)?.kind;
			if (kind === undefined) throw noSuchProfile(profileId);
			return parts.meta.set(
				kind,
				session,
				key,
				value,
				isFollowedKind(kind)
					? sessionNameOf(parts.saved.current.session_names, kind, session)
					: undefined,
			);
		},
	};
}
