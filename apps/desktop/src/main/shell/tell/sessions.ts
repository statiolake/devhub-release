/**
 * Past sessions as the command line reaches them (`devhub --tell agent
 * sessions`, `agent resume`).
 */

import type {
	PastSession,
	KnownSession,
	SessionScope,
} from "../../../model/pastSession.js";
import type { MachineFolder } from "../../../model/machineId.js";
import { requestedOnMachine } from "../../../model/location.js";
import { type FolderOpens } from "../folderOpens.js";
import { openWorkspace } from "../openNamed.js";
import { requestedLocation } from "../../../model/intents.js";
import { isFollowedKind } from "../../../model/agentProfile.js";
import type {
	SessionId,
	AgentId,
	WorkspaceId,
	AgentProfileId,
} from "../../../model/ids.js";
import type { StartModel } from "../../../model/agentModel.js";
import type { SessionContext } from "../../orchestrator/sessionContext.js";
import type { AgentStart } from "../../../model/paneCommands.js";
import type { AppModel } from "../../../model/appModel.js";
import { noSuchProfile, type AgentProfiles } from "../agentProfiles.js";
import type { SessionMetaKeeper } from "../sessionMetaKeeper.js";
import type { WorktreeResume } from "../worktreeResume.js";
import type { PastSessions } from "../pastSessions.js";

export interface TellSessionsParts {
	readonly model: () => AppModel;
	readonly profiles: Pick<AgentProfiles, "configured">;
	readonly past: Pick<PastSessions, "listed" | "kept">;
	readonly meta: Pick<SessionMetaKeeper, "known" | "modelOf" | "set">;
	readonly folderOpens: Pick<FolderOpens, "ask">;
	readonly goOn: Pick<WorktreeResume, "resumeUnfocused">;
}

export interface TellSessions {
	/** As the agent picker lists them. */
	pastSessions(
		workspaceId: WorkspaceId,
		profileId: AgentProfileId,
	): Promise<readonly PastSession[]>;
	/**
	 * Go on with one in a new GUI Agent, as the picker does: here, or in its own
	 * worktree (opened, or checked out again). Answers the new Agent's id.
	 */
	resumeSession(
		workspaceId: WorkspaceId,
		profileId: AgentProfileId,
		session: PastSession,
		/** Absent: the model the session ran on, else the profile's. */
		model?: StartModel,
		context?: SessionContext,
		held?: AgentStart["held"],
	): Promise<AgentId>;
	/**
	 * Of `folder`, whether or not a Workspace has it open (`here`), or of every
	 * folder, newest first and bounded by each listing (`everywhere`).
	 */
	pastSessionsIn(
		folder: MachineFolder,
		profileId: AgentProfileId,
		scope: SessionScope,
	): Promise<readonly PastSession[]>;
	readonly sessionPresent: PastSessions["kept"];
	/** From `session-meta.json`, and the open Agent running it now, if one is. */
	knownSession(profileId: AgentProfileId, session: SessionId): KnownSession;
	/**
	 * In `folder`, opened as a Workspace if it is not open (in the Sidebar,
	 * unselected, nothing focused), or, for a session of another worktree
	 * (`session.worktree`), in that worktree of the clone at `folder`.
	 */
	resumeSessionIn(
		folder: MachineFolder,
		profileId: AgentProfileId,
		session: PastSession,
		model?: StartModel,
		context?: SessionContext,
		held?: AgentStart["held"],
	): Promise<AgentId>;
	/**
	 * Set (or, with undefined, remove) one pair of a session no agent runs now;
	 * answers its pairs. Refused for a session an agent runs: that is `agent
	 * meta`'s.
	 */
	setSessionMeta(
		profileId: AgentProfileId,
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
		pastSessionsIn: ({ machine, root }, profileId, scope) =>
			parts.past.listed(requestedOnMachine(machine, root), profileId, scope),
		resumeSession: (workspaceId, profileId, session, model, context, held) =>
			parts.goOn.resumeUnfocused(
				openWorkspace(parts.model(), workspaceId).location,
				() => Promise.resolve(openWorkspace(parts.model(), workspaceId).id),
				profileId,
				session,
				model,
				context,
				held,
			),
		resumeSessionIn: (
			{ machine, root },
			profileId,
			session,
			model,
			context,
			held,
		) => {
			const place = requestedOnMachine(machine, root);
			return parts.goOn.resumeUnfocused(
				place,
				// An Agent asks, not a person: nothing selected, shown or focused.
				async () =>
					(
						await parts.folderOpens.ask({
							location: requestedLocation(place),
							to: "nowhere",
							by: {},
						})
					).opened,
				profileId,
				session,
				model,
				context,
				held,
			);
		},
		sessionPresent: (folder, profileId, session) =>
			parts.past.kept(folder, profileId, session),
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
			return parts.meta.set(kind, session, key, value);
		},
	};
}
