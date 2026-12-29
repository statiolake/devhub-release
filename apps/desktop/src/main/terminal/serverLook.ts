/**
 * What is on the tmux server on a socket, read one way: whose it is, its
 * sessions, its clients and every PTY window, in one client's answer. All
 * that DevHub decides about a server and what is on it is decided on one of
 * these, so what is acted on is what that same server said it has.
 */

import { activityCounters, COUNTER } from "../diagnostics/counters.js";
import { SERVER_LOOK_RECORD } from "../pty/ptyServer.js";
import { PROTOCOL_OPTION, PROTOCOL_VALUE } from "../pty/tmux/serverConfig.js";
import {
	FIELD_SEPARATOR,
	RECORD_SEPARATOR,
	shapeFailure,
	splitRecords,
	fieldsOf,
} from "./command.js";
import {
	PTY_MARKED_FILTER,
	PTY_WINDOW_FORMAT,
	type PtyWindow,
	ptyWindowsFrom,
} from "./ptyWindows.js";
import type { TmuxOutput } from "./tmuxClient.js";
import type { ServerCalls } from "./tmuxServer.js";
import {
	SESSION_FIELDS,
	SESSION_FORMAT,
	type SessionInfo,
	sessionsFrom,
} from "./tmuxSessions.js";

/** What is on a server of DevHub's. */
export interface ServerLook {
	/** Its pid, which tells this server from a later one; "" with no server. */
	readonly serverPid: string;
	readonly sessions: readonly SessionInfo[];
	/** Every client's pid: DevHub's machine streams, an older build's views. */
	readonly clients: readonly number[];
	/** Every window of `devhub-pty`, whoever's. */
	readonly windows: readonly PtyWindow[];
}

/** No server: nothing is on it. */
export const NO_SERVER: ServerLook = {
	serverPid: "",
	sessions: [],
	clients: [],
	windows: [],
};

/** Whether a server answered this look. */
export const serverRuns = (look: Pick<ServerLook, "serverPid">): boolean =>
	look.serverPid !== NO_SERVER.serverPid;

/**
 * The server's protocol marker and its pid.
 *
 * `display-message -p` rather than `show-options -gqv`: the option is
 * reachable from a format, and a format puts the answer in the same record
 * stream as the listings that follow it in the same client.
 */
const MARKER_FORMAT =
	[SERVER_LOOK_RECORD, `#{${PROTOCOL_OPTION}}`, "#{pid}"].join(
		FIELD_SEPARATOR,
	) + RECORD_SEPARATOR;

const CLIENT_FORMAT = "#{client_pid}" + RECORD_SEPARATOR;

/**
 * The record that says a listing in the queue finished.
 *
 * tmux ends a client's queue at the first command that fails, so "how far did
 * the queue get" is the only way to attribute a failure to a command: without
 * it, a `list-sessions` that failed and a `list-panes` that did both leave
 * the marker and nothing after it. One extra command in the same client costs
 * no process and makes the split exact.
 */
export const LISTED_RECORD = "listed";

/** The commands that print it. */
export const SAY_LISTED = [
	"display-message",
	"-p",
	LISTED_RECORD + RECORD_SEPARATOR,
];

/**
 * Look at the server: "wrong" for one that is not DevHub's, which nothing is
 * read of. The marker is read first in the queue, so what follows it is that
 * server's.
 */
export async function lookAtServer(
	at: ServerCalls,
): Promise<ServerLook | "wrong"> {
	activityCounters.record(COUNTER.tmuxListSessions);
	return readServerLook(
		await at.run([
			...["display-message", "-p", MARKER_FORMAT, ";"],
			...["list-sessions", "-F", SESSION_FORMAT, ";"],
			...[...SAY_LISTED, ";"],
			...["list-clients", "-F", CLIENT_FORMAT, ";"],
			...[...SAY_LISTED, ";"],
			...["list-panes", "-a", "-f", PTY_MARKED_FILTER],
			...["-F", PTY_WINDOW_FORMAT, ";"],
			...SAY_LISTED,
		]),
	);
}

/** What `lookAtServer`'s queue answered, in the order it was asked. */
export function readServerLook(
	output: Pick<TmuxOutput, "success" | "stdout" | "noServer" | "refusal">,
): ServerLook | "wrong" {
	// The marker did not answer: no server, or tmux's own refusal, which says
	// nothing of whose the server is.
	if (!output.success && output.stdout.byteLength === 0) {
		if (output.noServer) return NO_SERVER;
		throw output.refusal();
	}
	const records = splitRecords(output.stdout);
	const marker = records[0]?.split(FIELD_SEPARATOR);
	if (marker === undefined || marker[0] !== SERVER_LOOK_RECORD)
		throw shapeFailure("no marker where the marker record should be");
	if (marker[1] !== PROTOCOL_VALUE) return "wrong";
	const serverPid = marker[2] ?? "";
	let index = 1;
	const take = (): readonly string[] => {
		const end = records.indexOf(LISTED_RECORD, index);
		const taken = records.slice(index, end === -1 ? undefined : end);
		index = end === -1 ? records.length : end + 1;
		// A server that went away between two of the commands has nothing on it.
		if (end === -1 && !output.noServer) throw output.refusal();
		return taken;
	};
	const sessions = sessionsFrom(
		take().map((record) => fieldsOf(record, SESSION_FIELDS.length)),
	);
	// tmux refuses to list the clients, or every pane, of a server with no
	// session ("no current target": it looks for a current one first), and
	// DevHub's has none before its first PTY and after its last: nothing there.
	if (!output.success && sessions.length === 0 && index === records.length)
		return { ...NO_SERVER, serverPid };
	const clients = take().map((record) => {
		if (!/^\d+$/u.test(record))
			throw shapeFailure("a client that is not a number");
		return Number(record);
	});
	const windows = ptyWindowsFrom(take());
	if (index !== records.length)
		throw shapeFailure("nothing after the listing of every PTY window");
	return { serverPid, sessions, clients, windows };
}
