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
/** Which earlier sessions a picker lists: the Workspace's directory's, or every directory's. */
export const sessionScope = oneOf(...SESSION_SCOPES);

/** The worktree an earlier session ran in, when it is not the Workspace's own. */
const sessionWorktree = recordOf<SessionWorktree>({
	/** The worktree's folder: where it is, or was. */
	path: text,
	/** The branch checked out there, or the one the CLI last recorded. */
	branch: optional(text),
	/**
	 * The folder is still a worktree of the repository. When it is not,
	 * choosing the row makes it again (`shell/sessionWorktree.ts`).
	 */
	present: flag,
});

/**
 * A listed session a page sent back to be gone on with in its worktree,
 * checked: the fields the resume reads, each of the type the listing gave it.
 */
export const sessionElsewhere = recordOf<SessionElsewhere>({
	id: session,
	worktree: sessionWorktree,
	cwd: optional(text),
});

/** An earlier session a row stands for: what its preview is read by. */
export interface SessionRowWire extends Pick<PastSession, "cwd" | "updatedAt"> {
	readonly place: RequestedLocation;
	readonly profileId: AgentProfileId;
	/** The CLI's name, for what the preview says ("Claude"). */
	readonly cli: string;
	readonly session: SessionId;
}
