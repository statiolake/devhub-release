/**
 * The earlier sessions of an Agent's CLI, as a page lists and names them: the
 * resume picker's (`ipc/conversation.ts`) and the agent picker's
 * (`ipc/picker.ts`).
 */

import { SESSION_SCOPES } from "../model/pastSession.js";
import type { SessionId, AgentProfileId } from "../model/ids.js";
import type { RequestedLocation } from "../model/location.js";
import {
	flag,
	oneOf,
	optional,
	record,
	session,
	type Taken,
	text,
} from "./takes.js";
/** Which earlier sessions a picker lists: the Workspace's directory's, or every directory's. */
export const sessionScope = oneOf(...SESSION_SCOPES);

/** The worktree an earlier session ran in, when it is not the Workspace's own. */
export const sessionWorktree = record({
	/** The worktree's folder: where it is, or was. */
	root: text,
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
export const sessionElsewhere = record({
	id: session,
	worktree: sessionWorktree,
	cwd: optional(text),
});
export type SessionElsewhere = Taken<typeof sessionElsewhere>;

/** An earlier session a row stands for: what its preview is read by. */
export interface SessionRowWire {
	readonly place: RequestedLocation;
	readonly profileId: AgentProfileId;
	/** The CLI's name, for what the preview says ("Claude"). */
	readonly cli: string;
	readonly session: SessionId;
	/** The directory the listing said it ran in. */
	readonly cwd?: string;
	/** When it last changed, in ms since the epoch, when the CLI says. */
	readonly updatedAt?: number;
}
