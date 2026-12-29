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
import { isWorkspaceId, isAgentId } from "../../model/ids.js";
import { isAbsolutePath } from "../../model/pathNames.js";

export const CONTEXT_OPTION = "@devhub-context";
export const WORKSPACE_ID_OPTION = "@devhub-workspace-id";
export const ROOT_OPTION = "@devhub-root";
export const AGENT_ID_OPTION = "@devhub-agent-id";

/**
 * Which DevHub made the session: the id of the DevHub that wrote it
 * (`DevHubOwner`, one per user-data directory). The marker tuple says a
 * session is *a* DevHub's; this says whose. A host reached by two Macs, or
 * by two profiles of one, has one server with every DevHub's sessions on it
 * under the same markers, and only the owner may ever close one
 * (`sessionSweep.ts`). Not identity: a session from before the owner existed
 * has none, and is given its DevHub's when that DevHub's model names it.
 */
export const OWNER_OPTION = "@devhub-owner";

export const GLOBAL_CONTEXT = "global";
export const WORKSPACE_CONTEXT = "workspace";
export const AGENT_CONTEXT = "agent";

/**
 * An Agent's own terminal from an older build. Its own context rather than an
 * Agent's or the Workspace's, because it is neither: it is taken in as a
 * terminal of its Workspace (`olderSessions.ts`), and the sweep accounts for
 * none.
 */
export const TERMINAL_CONTEXT = "terminal";

/**
 * The session's own marker context: it is the server's, as Scratch is, and
 * no one Workspace's or Agent's.
 */
export const PTY_CONTEXT = "pty";

export const GLOBAL_ID = "global";

/** The marker value a session that is not an Agent carries: a mark on tmux's session, not a pane's origin (`model/paneOrigin.ts`), whose word happens to be the same. */
export const NO_AGENT_MARK = "none";

const SESSION_RECORD = "session";

/**
 * One session's whole identity, as tmux expands it: the record kind, the name,
 * then the four markers, with the root last because it is the only value that
 * may contain a newline of its own.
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

/** The part of a listing that says whether DevHub wrote the session. */
type SessionMarking = Pick<
	SessionInfo,
	"name" | "context" | "workspaceMark" | "root" | "agentMark"
>;

export interface SessionInfo {
	readonly name: string;
	readonly context: string | undefined;
	/** `@devhub-workspace-id` as it reads: a Workspace's id, or a word (`GLOBAL_ID`). */
	readonly workspaceMark: string | undefined;
	readonly root: string | undefined;
	/** `@devhub-agent-id` as it reads: an Agent's id, or a word (`NO_AGENT_MARK`). */
	readonly agentMark: string | undefined;
	/** The DevHub that made it (`OWNER_OPTION`); undefined for one from before. */
	readonly owner: string | undefined;
}

/**
 * A marker as read from a format expansion. DevHub never writes an empty
 * marker, so empty is how an unset one arrives — the same answer the
 * per-field `show-options` gave by returning no output at all.
 */
export function markerValue(raw: string | undefined): string | undefined {
	return raw === "" ? undefined : raw;
}

/**
 * The agent-id marker, as the rest of this file compares it.
 *
 * `@devhub-agent-id` joined the marker tuple after the other three, and tmux
 * has no way to say "this option was written as empty" — an unset option and
 * an empty one read back the same. So a session DevHub itself created before
 * the marker existed carries `@devhub-context`, `@devhub-workspace-id` and
 * `@devhub-root` exactly, and nothing here. That session is DevHub's own, on
 * DevHub's own socket, under DevHub's own server protocol marker; it is not a
 * foreign resource, and the fact it states about agents is the one `none`
 * states.
 *
 * Reading it that way *here* is deliberate. This is the boundary where a
 * session's markers become the tuple every comparison above uses, so the
 * older spelling is decoded once and `markedRecord` stays an exact match on a
 * canonical tuple.
 *
 * The absence is not read as permission for anything: an Agent session still
 * has to carry a real id, and `none` is not one, so an agent-context session
 * with no marker stays unowned exactly as before.
 */
function agentIdMarker(raw: string | undefined): string {
	return raw === undefined ? NO_AGENT_MARK : raw;
}

/**
 * The session records of a listing, as identities.
 *
 * A record that does not say it is a session is malformed provider output, not
 * a session to be read anyway — the same fail-closed rule the record widths
 * already carry.
 */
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
			// Last, because it is the field whose value may itself contain a
			// newline; the record separator is what ends it either way.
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
 * The record of a session that is DevHub's, by its whole marker tuple;
 * undefined for one that is not (its owner is not asked: it is *a*
 * DevHub's whichever wrote it). The one place that says what marks a
 * session of each kind.
 */
export function markedRecord(
	session: SessionMarking,
	/** This person's home there, which Scratch's root is. */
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
			isAgentId(agentMark) &&
			isWorkspaceId(workspaceMark) &&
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
			return isWorkspaceId(workspaceMark) && isWorkspaceSessionName(name, root)
				? { kind: "workspace", workspaceId: workspaceMark, sessionName: name }
				: undefined;
		case TERMINAL_CONTEXT: {
			const terminalId = terminalIdOfSession(name);
			return isWorkspaceId(workspaceMark) && terminalId !== undefined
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

/** Whether the session every PTY is a window of is there. */
export function hasPtySession(sessions: readonly SessionInfo[]): boolean {
	return sessions.some((session) => session.name === PTY_SESSION);
}
