/**
 * The earlier sessions of an Agent's CLI, as a page lists and names them: the
 * resume picker's (`ipc/conversation.ts`) and the agent picker's
 * (`ipc/picker.ts`).
 */

import {
	type PastSession,
	SESSION_SCOPES,
	type SessionWorktree,
	type SessionElsewhere,
} from "../model/pastSession.js";
import type { SessionId, AgentProfileId } from "../model/ids.js";
import type { RequestedLocation } from "../model/location.js";
import { recordOf, flag, oneOf, optional, session, text } from "./takes.js";
export const sessionScope = oneOf(...SESSION_SCOPES);

const sessionWorktree = recordOf<SessionWorktree>({
	path: text,
	branch: optional(text),
	present: flag,
});

export const sessionElsewhere = recordOf<SessionElsewhere>({
	id: session,
	worktree: sessionWorktree,
	cwd: optional(text),
});

/** What its preview is read by. */
export interface SessionRowWire extends Pick<PastSession, "cwd" | "updatedAt"> {
	readonly place: RequestedLocation;
	readonly profileId: AgentProfileId;
	/** "Claude". */
	readonly cli: string;
	readonly sessionId: SessionId;
}
