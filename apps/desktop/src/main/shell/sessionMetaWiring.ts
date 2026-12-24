/**
 * Where what is kept of each CLI session is put together, and handed over
 * whole: its file as it was read, and what keeps it in step with the Agents
 * (`SessionMetaKeeper`).
 */

import type { AgentId } from "../../model/ids.js";
import type { UserIntent } from "../../model/intents.js";
import type { GivenBack } from "../../model/sessionMeta.js";
import type { Notices } from "./notices.js";
import type { OpenSessions } from "./openSessions.js";
import type { AppModel } from "../../model/appModel.js";
import type { SessionMetaLoad } from "../agent/conversation/sessionMetaFile.js";
import { SessionMetaKeeper } from "./sessionMetaKeeper.js";
import type { AgentProfiles } from "./agentProfiles.js";
import { mendedNotice } from "./stateUnread.js";

export interface SessionMetaParts {
	/** The file as the start read it (`startingState`). */
	readonly file: SessionMetaLoad;
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly openSessions: Pick<OpenSessions, "now">;
	readonly profiles: Pick<AgentProfiles, "configured">;
	readonly notices: Notices;
	/** An intent, answered once everything it started has ended. */
	readonly dispatch: (intent: UserIntent) => Promise<unknown>;
	/** An Agent as the person knows it, to say which one a failure is of. */
	readonly agentCalled: (agentId: AgentId) => string;
}

/** What was kept of the sessions; a file that would not read, or not whole, is said. */
export function wireSessionMeta(parts: SessionMetaParts): SessionMetaKeeper {
	const { file } = parts;
	const keeper = new SessionMetaKeeper(file.index, {
		agents: () =>
			parts.model().workspaces.flatMap((workspace) => workspace.agents),
		runs: (agentId, session) => {
			parts.model().setAgentSession(agentId, session);
		},
		sessionOf: (agentId) => parts.openSessions.now(agentId),
		giveBack: (agentId, given) => {
			giveBack(parts, agentId, given);
		},
		profileArgs: (profileId) => parts.profiles.configured(profileId)?.args,
	});
	parts.notices.fileSaid(file.refused);
	if (file.mended !== undefined)
		parts.notices.report(
			mendedNotice(file.mended, file.index.path, {
				key: "session-meta-mended",
				of: "止めたセッションの記録",
			}),
		);
	return keeper;
}

/**
 * Give an Agent back what its session was known by, after this save: each is
 * an intent of its own, and one that fails is said and holds up no other.
 */
function giveBack(
	{ dispatch, notices, agentCalled }: SessionMetaParts,
	agentId: AgentId,
	{ name, meta, managed }: GivenBack,
): void {
	const called = () => agentCalled(agentId);
	queueMicrotask(() => {
		void (async () => {
			if (name !== undefined)
				await dispatch({ type: "rename_agent", agentId, name }).catch(
					notices.sayFailure(`${called()} にセッション名 ${name} を戻す処理`),
				);
			if (managed)
				await dispatch({
					type: "set_agent_managed",
					agentId,
					managed: true,
				}).catch(
					notices.sayFailure(`${called()} を Orchestrator の管理下に戻す処理`),
				);
			for (const [key, value] of Object.entries(meta))
				await dispatch({ type: "set_agent_meta", agentId, key, value });
		})().catch(
			notices.sayFailure(`${called()} にセッションのメタデータを戻す処理`),
		);
	});
}
