import type { AgentId } from "../../model/ids.js";
import { SESSION_RECORDS, type GivenBack } from "../../model/sessionMeta.js";
import type { Notices } from "./notices.js";
import type { OpenSessions } from "./openSessions.js";
import type { AppModel } from "../../model/appModel.js";
import type { SessionMetaLoad } from "../agent/conversation/sessionMetaFile.js";
import { SessionMetaKeeper } from "./sessionMetaKeeper.js";
import type { AgentProfiles } from "./agentProfiles.js";
import { mendedNotice } from "./stateUnread.js";
import type { Operations } from "./operations.js";

export interface SessionMetaParts {
	readonly file: SessionMetaLoad;
	readonly model: () => AppModel;
	readonly openSessions: Pick<OpenSessions, "now">;
	readonly profiles: Pick<AgentProfiles, "configured">;
	readonly notices: Notices;
	readonly dispatch: Operations["dispatch"];
	readonly agentCalled: AppModel["agentCalled"];
}

export function wireSessionMeta(parts: SessionMetaParts): SessionMetaKeeper {
	const { file } = parts;
	const keeper = new SessionMetaKeeper(file.index, {
		agents: () => parts.model().agents,
		runs: (agentId, sessionId) => {
			parts.model().setAgentSession(agentId, sessionId);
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
				of: SESSION_RECORDS,
			}),
		);
	return keeper;
}

/**
 * After this save: each is an intent of its own, and one that fails is said and
 * holds up no other.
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
				await dispatch({ kind: "rename_agent", agentId, name }).catch(
					notices.sayFailure(`${called()} にセッション名 ${name} を戻す処理`),
				);
			if (managed)
				await dispatch({
					kind: "set_agent_managed",
					agentId,
					managed: true,
				}).catch(
					notices.sayFailure(`${called()} を Orchestrator の管理下に戻す処理`),
				);
			for (const [key, value] of Object.entries(meta))
				await dispatch({ kind: "set_agent_meta", agentId, key, value });
		})().catch(
			notices.sayFailure(`${called()} にセッションのメタデータを戻す処理`),
		);
	});
}
