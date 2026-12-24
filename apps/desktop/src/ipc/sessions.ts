/**
 * The earlier sessions of an Agent's CLI, as a page lists and names them: the
 * resume picker's (`ipc/conversation.ts`) and the agent picker's
 * (`ipc/picker.ts`).
 */

import type { AgentId, SessionId } from "../model/ids.js";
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
export const sessionScope = oneOf("here", "everywhere");
export type SessionScopeWire = Taken<typeof sessionScope>;

/** One earlier session of an Agent's CLI, as the resume picker and the agent picker list it. */
export interface PastSessionWire {
	/**
	 * What resuming it hands the CLI — `/resume`, or a launch's `resume`:
	 * Claude's session id, Codex's thread id.
	 */
	readonly id: SessionId;
	readonly title: string;
	/** When it last changed, in ms since the epoch, when the CLI says. */
	readonly updatedAt?: number;
	/** The directory it ran in, when the CLI says. */
	readonly cwd?: string;
	/** The git branch it was last on, when the CLI recorded one. */
	readonly branch?: string;
	/**
	 * Whether an Agent in the Workspace can go on with it. Claude resumes a
	 * session only in the directory it ran in; the picker shows another
	 * directory's and says so rather than offering it.
	 */
	readonly resumableHere: boolean;
	/**
	 * It ran in another worktree of the Workspace's repository, on another
	 * branch: which one. Choosing it resumes it there — that worktree's
	 * Workspace, opened or focused, or the worktree made again when it is
	 * gone — rather than in the Workspace the list was asked for.
	 */
	readonly worktree?: SessionWorktreeWire;
	/** What the open Agent on it is called, or what a person named the one that ran it. */
	readonly agentName?: string;
	/** The open Agent on it: choosing the row goes there. */
	readonly liveAgentId?: AgentId;
}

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
export type SessionWorktreeWire = Taken<typeof sessionWorktree>;

/** One message of a session's last exchanges, as the resume picker previews it. */
export interface SessionPreviewLineWire {
	readonly role: "person" | "agent";
	readonly text: string;
}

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
	readonly profileId: string;
	/** The CLI's name, for what the preview says ("Claude"). */
	readonly cli: string;
	readonly session: SessionId;
	/** The directory the listing said it ran in. */
	readonly cwd?: string;
	/** When it last changed, in ms since the epoch, when the CLI says. */
	readonly updatedAt?: number;
}
