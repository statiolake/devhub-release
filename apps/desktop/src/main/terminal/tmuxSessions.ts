/**
 * Whose a tmux session is, and what: the markers DevHub writes on each
 * session it makes, the formats that read them, and the rule that says a
 * session is DevHub's (`isMarked`). A session is never taken for DevHub's
 * by its name.
 */

import {
	SCRATCH_SESSION,
	isWorkspaceSessionName,
	agentSessionName,
	terminalIdOfSession,
} from "../pty/tmux/legacySessions.js";
import { PTY_SESSION } from "../pty/tmux/names.js";
import {
	FIELD_SEPARATOR,
	RECORD_SEPARATOR,
	shapeFailure,
	MAX_ROOT_METADATA_BYTES,
	NOT_ASKED_FOR,
} from "./command.js";
import type { OwnedSessionRecord } from "./ports.js";
import { type AgentId, type WorkspaceId, isId } from "../../model/ids.js";
import { isAbsolutePath } from "../../model/pathNames.js";

export const CONTEXT_OPTION = "@devhub-context";
export const WORKSPACE_ID_OPTION = "@devhub-workspace-id";
export const ROOT_OPTION = "@devhub-root";
export const AGENT_ID_OPTION = "@devhub-agent-id";

/**
 * Which DevHub made the session (`owner.ts`): the other markers say it is a
 * DevHub's, this says whose.
 */
export const OWNER_OPTION = "@devhub-owner";

export const GLOBAL_CONTEXT = "global";
export const WORKSPACE_CONTEXT = "workspace";
export const AGENT_CONTEXT = "agent";

/**
 * An Agent's own terminal from an older build: neither an Agent's nor the
 * Workspace's, it is taken in as a terminal of its Workspace
 * (`olderSessions.ts`).
 */
export const TERMINAL_CONTEXT = "terminal";

/** The PTY session's: no one Workspace's or Agent's. */
export const PTY_CONTEXT = "pty";

export const GLOBAL_ID = "global";

/**
 * A session that is not an Agent's. Not a pane's origin
 * (`model/paneOrigin.ts`), whose word happens to be the same.
 */
export const NO_AGENT_MARK = "none";

const SESSION_RECORD = "session";

/**
 * The root is last because it is the only value that may contain a newline of
 * its own.
 */
export const SESSION_FIELDS = [
	SESSION_RECORD,
	"#{session_name}",
	`#{${CONTEXT_OPTION}}`,
	`#{${WORKSPACE_ID_OPTION}}`,
	`#{${AGENT_ID_OPTION}}`,
	`#{${OWNER_OPTION}}`,
	`#{${ROOT_OPTION}}`,
];

export const SESSION_FORMAT =
	SESSION_FIELDS.join(FIELD_SEPARATOR) + RECORD_SEPARATOR;

const MAX_SESSIONS = 1024;

type SessionMarking = Pick<
	SessionInfo,
	"name" | "context" | "workspaceMark" | "root" | "agentMark"
>;

export interface SessionInfo {
	readonly name: string;
	readonly context: string | undefined;
	/** A Workspace's id, or a word (`GLOBAL_ID`). */
	readonly workspaceMark: string | undefined;
	readonly root: string | undefined;
	/** An Agent's id, or a word (`NO_AGENT_MARK`). */
	readonly agentMark: string | undefined;
	/** Undefined for one from before owners. */
	readonly owner: string | undefined;
}

/**
 * DevHub never writes an empty marker, so empty is how an unset one arrives.
 */
export function markerValue(raw: string | undefined): string | undefined {
	return raw === "" ? undefined : raw;
}

/**
 * `@devhub-agent-id` joined the markers after the other three, so a session
 * DevHub made before it carries those exactly and nothing here: what it states
 * about Agents is what `none` states. Decoded here, so that `markedRecord`
 * stays an exact match. It permits nothing: an Agent's session still has to
 * carry a real id.
 */
function agentIdMarker(raw: string | undefined): string {
	return raw === undefined ? NO_AGENT_MARK : raw;
}

export function sessionsFrom(records: readonly string[][]): SessionInfo[] {
	if (records.length > MAX_SESSIONS) {
		throw shapeFailure("more sessions than DevHub will read");
	}
	return records.map((record) => {
		if (record[0] !== SESSION_RECORD) {
			throw shapeFailure(NOT_ASKED_FOR);
		}
		return {
			name: record[1],
			context: markerValue(record[2]),
			workspaceMark: markerValue(record[3]),
			agentMark: agentIdMarker(markerValue(record[4])),
			owner: markerValue(record[5]),
			root: markerValue(record[6]),
		};
	});
}

export function isRootMetadata(value: string): boolean {
	return (
		value.length > 0 &&
		value.length <= MAX_ROOT_METADATA_BYTES &&
		isAbsolutePath(value)
	);
}

/**
 * The record of a session that is a DevHub's, whichever's, by its whole marker
 * tuple.
 */
export function markedRecord(
	session: SessionMarking,
	/** Scratch's root. */
	home: string,
): OwnedSessionRecord | undefined {
	const { name, context, workspaceMark, root, agentMark } = session;
	if (
		workspaceMark === undefined ||
		root === undefined ||
		!isRootMetadata(root)
	)
		return undefined;
	if (context === AGENT_CONTEXT)
		return agentMark !== undefined &&
			isId<AgentId>(agentMark) &&
			isId<WorkspaceId>(workspaceMark) &&
			name === agentSessionName(agentMark)
			? {
					kind: "agent",
					agentId: agentMark,
					workspaceId: workspaceMark,
					sessionName: name,
				}
			: undefined;
	// No other session is an Agent's.
	if (agentMark !== NO_AGENT_MARK) return undefined;
	switch (context) {
		// The anchor an older build's bootstrap made.
		case GLOBAL_CONTEXT:
			return workspaceMark === GLOBAL_ID &&
				name === SCRATCH_SESSION &&
				root === home
				? { kind: "scratch", sessionName: name }
				: undefined;
		case PTY_CONTEXT:
			return workspaceMark === GLOBAL_ID && name === PTY_SESSION
				? { kind: "pty-session", sessionName: name }
				: undefined;
		case WORKSPACE_CONTEXT:
			return isId<WorkspaceId>(workspaceMark) &&
				isWorkspaceSessionName(name, root)
				? { kind: "workspace", workspaceId: workspaceMark, sessionName: name }
				: undefined;
		case TERMINAL_CONTEXT: {
			const terminalId = terminalIdOfSession(name);
			return isId<WorkspaceId>(workspaceMark) && terminalId !== undefined
				? {
						kind: "terminal",
						terminalId,
						workspaceId: workspaceMark,
						sessionName: name,
					}
				: undefined;
		}
		default:
			return undefined;
	}
}

export function isMarked(session: SessionMarking, home: string): boolean {
	return markedRecord(session, home) !== undefined;
}

export function hasPtySession(sessions: readonly SessionInfo[]): boolean {
	return sessions.some((session) => session.name === PTY_SESSION);
}
