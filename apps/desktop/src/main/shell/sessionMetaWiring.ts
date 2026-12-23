/**
 * Where the metadata kept for each CLI session is put together, and handed
 * over whole: its file read, and what keeps it in step with the Agents
 * (`SessionMetaKeeper`).
 */

import { join } from "node:path";
import type { Notices } from "./notices.js";
import type { OpenSessions } from "./openSessions.js";
import type { SessionNames } from "./sessionNames.js";
import type { AppModel } from "../../model/appModel.js";
import { SessionMetaFile } from "../agent/conversation/sessionMetaFile.js";
import { SessionMetaKeeper } from "./sessionMetaKeeper.js";
import type { AgentProfiles } from "./agentProfiles.js";
import { mendedNotice } from "./stateUnread.js";
import { STATE_FILES } from "../storage/recordFiles.js";

export interface SessionMetaParts {
	/** Where DevHub's state is: `state.json`'s folder. */
	readonly stateFolder: string;
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly openSessions: Pick<OpenSessions, "now">;
	readonly names: Pick<SessionNames, "restoreSessionMeta">;
	readonly profiles: Pick<AgentProfiles, "configured">;
	readonly notices: Notices;
}

/** The metadata as it was kept; a file that would not read, or not whole, is said. */
export function wireSessionMeta(parts: SessionMetaParts): SessionMetaKeeper {
	const path = join(parts.stateFolder, STATE_FILES.sessionMeta);
	const file = SessionMetaFile.load(path);
	const keeper = new SessionMetaKeeper(file.index, {
		agents: () =>
			parts.model().workspaces.flatMap((workspace) => workspace.agents),
		runs: (agentId, session) => {
			parts.model().setAgentSession(agentId, session);
		},
		sessionOf: (agentId) => parts.openSessions.now(agentId),
		restore: (agentId, meta, managed) => {
			parts.names.restoreSessionMeta(agentId, meta, managed);
		},
		profileArgs: (profileId) => parts.profiles.configured(profileId)?.args,
	});
	parts.notices.fileSaid(file.refused);
	if (file.mended !== undefined)
		parts.notices.report(
			mendedNotice(file.mended, path, {
				key: "session-meta-mended",
				of: "止めたセッションの記録",
			}),
		);
	return keeper;
}
