/**
 * DevHub's tmux-backed terminal runtime.
 *
 * Ported from the Tauri app's `src-tauri/src/terminal/mod.rs`. This module is
 * the only owner of DevHub's tmux socket, session names and marker options. The
 * app model above it sees domain targets and inspection counts; tmux names,
 * formats, process output and child handles stop here.
 *
 * Why tmux at all: a terminal surface must survive the app. The shell runs in
 * the tmux server, and a surface is a short-lived tmux *client* on a PTY. Closing
 * a window, or quitting DevHub, kills clients — never sessions — so the same
 * shell, with its scrollback and its running command, is there on the next
 * launch. That is the feature; the marker protocol below is what makes it safe.
 *
 * Ownership is never assumed from a name. A session is DevHub's only if the
 * server carries `@devhub-protocol 1` *and* the session carries the full
 * `@devhub-context` / `@devhub-workspace-id` / `@devhub-root` triple that
 * matches the target being asked for. Anything else — a foreign server, a
 * partially created session, a same-named session with different metadata — is
 * an opaque resource: it is counted, never named, and never killed or repaired
 * in place. Every destructive command re-reads the marker and the session list
 * immediately before it runs, and reads the result back afterwards.
 *
 * The Rust ran these probes on worker threads behind a read/write gate. Node
 * runs them as awaited child processes behind the same gate expressed as an
 * async lock: ordinary operations exclude a socket transition, and a transition
 * excludes everything, so no operation can slip between the final inventory of
 * the old socket and the commit of the new effective name.
 */

import { runtimesLetGo } from "../shell/lifecycle.js";
import {
	REAP_GRACE_TENTHS,
	REAP_SCRIPT,
	TREE_SCRIPT,
	treeLines,
	treeProcesses,
	type TreeProcess,
} from "./processTree.js";
import { shellQuote, shellQuoteArgv } from "../runtime/quote.js";
import { activityCounters, COUNTER } from "../diagnostics/counters.js";
import { localRuntime } from "../runtime/registry.js";
import type { ExecLimits, Runtime, RuntimeId } from "../runtime/runtime.js";
import { terminalEnvironment, type PtyLaunch, type PtyPlan } from "./pty.js";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { secretReaderLines } from "../secrets/secretLaunch.js";
import {
	FIELD_SEPARATOR,
	MAX_ROOT_METADATA_BYTES,
	OperationDeadline,
	MAX_OUTPUT_BYTES,
	MAX_STDERR_BYTES,
	RECORD_SEPARATOR,
	parseLines,
	parseOptionValue,
	parseCapture,
	parseRecords,
	serverReach,
	shapeFailure,
	splitRecords,
	type CommandOutput,
	type CommandSpec,
	type ResolvedExecutable,
} from "./command.js";
import {
	CancellationToken,
	isSafeTmuxArgument,
	isValidSocketName,
	PortFailure,
	portFailure,
	socketName,
	terminalOwnedSessions,
	terminalPreflight,
	type AgentSessionCommand,
	type MarkedSession,
	type OwnedSessionRecord,
	type RuntimeLaunchContext,
	type SocketName,
	type StateNames,
	type TerminalOwnedSessions,
	type TerminalPreflight,
} from "./ports.js";
import { failureText } from "../../model/wire.js";
import { mintPageId } from "../../model/paneCommands.js";
import { readTmuxLayout } from "../../model/tmuxWindowLayout.js";
import type { AdoptedTab } from "../pty/ptyServer.js";
import {
	PANE_TOOLS_VARIABLE,
	PANE_TOOLS_ZSH_DIRECTORY,
	paneToolsZshenv,
	USER_ZDOTDIR_VARIABLE,
} from "./paneTools.js";
import { CLIPBOARD_TOOLS, clipboardShimScript } from "./clipboardShims.js";
import { PANE_STATE, PANE_STATE_FIELDS } from "../pty/tmux/restore.js";
import { PTY_TARGET, type PtyMouseModes } from "../pty/tmux/input.js";
import {
	PTY_BELL_MESSAGE,
	PTY_DIED_MESSAGE,
	PTY_OPTION,
	PTY_SESSION,
} from "../pty/tmux/names.js";
import {
	agentSessionName,
	isWorkspaceSessionName,
	SCRATCH_SESSION,
	terminalIdOfSession,
	terminalSessionName,
} from "../pty/tmux/legacySessions.js";
import {
	PROTOCOL_OPTION,
	PROTOCOL_VALUE,
	serverConfig,
} from "../pty/tmux/serverConfig.js";

const CONTEXT_OPTION = "@devhub-context";
const WORKSPACE_ID_OPTION = "@devhub-workspace-id";
const ROOT_OPTION = "@devhub-root";
const AGENT_ID_OPTION = "@devhub-agent-id";
/**
 * Which DevHub made the session: the id of the DevHub that wrote it
 * (`DevHubOwner`, one per user-data directory). The marker tuple says a
 * session is *a* DevHub's; this says whose. A host reached by two Macs, or
 * by two profiles of one, has one server with every DevHub's sessions on it
 * under the same markers, and only the owner may ever close one
 * (`sessionSweep.ts`). Not identity: a session from before the owner existed
 * has none, and is given its DevHub's when that DevHub's model names it.
 */
const OWNER_OPTION = "@devhub-owner";
/** What an owner id may be: it is written into tmux's argv and config as is. */
export function isOwnerId(value: string): boolean {
	return /^[0-9a-f]{32}$/u.test(value);
}
const GLOBAL_CONTEXT = "global";
const WORKSPACE_CONTEXT = "workspace";
const AGENT_CONTEXT = "agent";
/**
 * An Agent's own terminal from an older build, drawn with its Agent
 * (`model/agentTerminal.ts`). Its own context rather than an Agent's or the
 * Workspace's, because it is neither: the sweep accounts for it by its
 * Agent's terminal, nothing reads its screen as an Agent, and it is never
 * recreated on demand as the Workspace's session is.
 */
const TERMINAL_CONTEXT = "terminal";
const GLOBAL_ID = "global";
/** The marker value a session that is not an Agent carries. */
const NO_AGENT = "none";
/** Which of the two answers in one inventory a record came from. */
const MARKER_RECORD = "marker";
const SESSION_RECORD = "session";
/**
 * One session's whole identity, as tmux expands it: the record kind, the name,
 * then the four markers, with the root last because it is the only value that
 * may contain a newline of its own.
 */
const SESSION_FIELDS = [
	SESSION_RECORD,
	"#{session_name}",
	`#{${CONTEXT_OPTION}}`,
	`#{${WORKSPACE_ID_OPTION}}`,
	`#{${AGENT_ID_OPTION}}`,
	`#{${OWNER_OPTION}}`,
	// When the session's window last produced output, to the second.
	//
	// It rides along on the listing every reconcile round already runs, so
	// it costs nothing to ask for, and it is what lets a round skip reading
	// the screen of an Agent that has not written anything since the last
	// one. `session_activity` is the wrong variable and was tried first: it
	// tracks a *client* attaching and typing, and sat unchanged through a
	// pane printing a line a second.
	//
	// Before the root, because the root is the field that keeps the last
	// place — see where it is read.
	"#{window_activity}",
	`#{${ROOT_OPTION}}`,
];
const SESSION_FORMAT = SESSION_FIELDS.join(FIELD_SEPARATOR) + RECORD_SEPARATOR;
/**
 * The server's protocol marker, in the same shape a session answers in.
 *
 * The value is the second field and the rest are empty, because one stream of
 * fixed-width records is what `parseRecords` reads and what makes the two
 * answers of an inventory tellable apart. The marker is a *server* fact, so
 * the trailing session fields have nothing to say and say nothing.
 *
 * `display-message -p` rather than `show-options -gqv`: the option is reachable
 * from a format, and a format is what puts the answer in the same record stream
 * as the listing that follows it in the same client.
 */
const MARKER_FORMAT =
	[
		MARKER_RECORD,
		`#{${PROTOCOL_OPTION}}`,
		// One more server fact rides along: which server this is — a
		// server's pid is what a fact stated to it once (the theme) is
		// remembered by.
		"#{pid}",
	]
		.concat(Array.from({ length: SESSION_FIELDS.length - 3 }, () => ""))
		.join(FIELD_SEPARATOR) + RECORD_SEPARATOR;
/**
 * The record that says the listing finished, in a round that reads screens.
 *
 * tmux ends a client's queue at the first command that fails, so "how far did
 * the queue get" is the only way to attribute a failure to a command. Without
 * this record a round with captures could not tell a `list-sessions` that
 * failed from a first `capture-pane` that did: both leave the marker and
 * nothing after it. One extra command in the same client costs no process and
 * makes the split exact.
 */
const LISTED_RECORD = "listed";
const LISTED_FORMAT = LISTED_RECORD + RECORD_SEPARATOR;
/**
 * What a batched listing says before each screen it read: the PTY's id, read
 * in the same client queue as the screen it guards, so a window that was
 * replaced cannot be read as the one asked for, and the title with it.
 */
const CAPTURE_RECORD = "capture";
/**
 * What closes a screen, so the record after it starts where DevHub says.
 *
 * `capture-pane` is the one answer in the stream that DevHub did not write a
 * format for, so it cannot terminate itself. A bare separator after it does,
 * and it cannot be forged from inside the pane: `RECORD_SEPARATOR` is a C0
 * control character, and a terminal consumes those rather than storing them in
 * a cell, so `capture-pane` — which renders cells — can never emit one.
 */
const CAPTURE_END_FORMAT = RECORD_SEPARATOR;
/**
 * How many screens one round will read.
 *
 * The whole round shares one answer and therefore one `MAX_OUTPUT_BYTES`, so
 * an unbounded batch would turn a busy machine's fifteenth Agent into a round
 * that fails for every Agent. Anything over the cap is simply not asked about
 * this round: nothing marks it read, so the next round asks first.
 */
const MAX_CAPTURES_PER_ROUND = 8;
/** Which of the two listings a record of `listClients` came from. */
const CLIENT_RECORD = "client";
/** One attached client: the tty it draws on and the session it is showing. */
const CLIENT_FIELDS = [CLIENT_RECORD, "#{client_tty}", "#{client_session}"];
const CLIENT_FORMAT = CLIENT_FIELDS.join(FIELD_SEPARATOR) + RECORD_SEPARATOR;
const MAX_SESSIONS = 1024;
const MAX_PANES = 1024;
const POLL_INTERVAL_MS = 5;
const DEFAULT_TIMEOUT_MS = 3_000;

/**
 * The variable a pane says which workbench it belongs to with.
 *
 * It is set once, on the session, at the moment DevHub creates it — because
 * that is the moment DevHub already knows the answer, and because a tmux
 * pane's environment is the one thing a shell, an editor spawned by `git
 * commit` and an Agent's child process all inherit identically.
 *
 * Deliberately *per session*, not per terminal. Two terminals of one Workspace
 * are one origin because they are one window, which is the whole claim.
 *
 * Absent is the honest "unknown", not a default: a `devhub` run from a login
 * shell or from a script has no origin, and the containing-Workspace rule is
 * what answers for it. See `routeOpen` in `../cli/route.ts`.
 */
export const DEVHUB_ORIGIN = "DEVHUB_ORIGIN";

/**
 * `<machine>\t<workspaceId | "scratch">\t<agentId | "none">`.
 *
 * A tab, because the three parts must stay unambiguous and none can contain
 * one: a `RuntimeId` is `local` or `ssh:<host>`, and a workspace or Agent id is
 * a UUID. Still one variable saying one thing — *which pane of DevHub is
 * asking* — and the Agent is the rest of that answer rather than a second fact:
 * an Agent's pane belongs to its Workspace's window **and** to the Agent, and a
 * reader told only the first cannot tell the two kinds of pane apart.
 *
 * The Agent field is always there, `none` when the session is not an Agent's.
 * See `NO_AGENT_ORIGIN` in `../cli/route.ts`, which is the one reader.
 */
export function originValue(
	machine: RuntimeId,
	context: string,
	workspaceId: string,
	agentId: string,
): string {
	const window = context === GLOBAL_CONTEXT ? "scratch" : workspaceId;
	return `${machine}\t${window}\t${agentId}`;
}

/** What the server's global marker says about who owns it. */
export type MarkerState = "absent" | "wrong" | "owned";

/**
 * One reading of a socket: who owns the server, and what is on it.
 *
 * The two travel together because they are one observation. A caller that held
 * a marker from one moment and a listing from another could act on a server
 * that changed owner in between.
 */
export interface Inventory {
	readonly marker: MarkerState;
	/** Empty unless the marker is `owned`; nothing else may be acted on. */
	readonly sessions: readonly SessionInfo[];
	/** An owned server's: its pid, which tells this server from a later one. */
	readonly serverPid?: string;
}

/** The part of a listing that says whether DevHub wrote the session. */
export type SessionMarking = Pick<
	SessionInfo,
	"name" | "context" | "workspaceId" | "root" | "agentId"
>;

export interface SessionInfo {
	readonly name: string;
	readonly context: string | undefined;
	readonly workspaceId: string | undefined;
	readonly root: string | undefined;
	readonly agentId: string | undefined;
	/** The DevHub that made it (`OWNER_OPTION`); undefined for one from before. */
	readonly owner: string | undefined;
	/**
	 * When this session's window last produced output, as tmux's
	 * `#{window_activity}` — a unix time in whole seconds. `undefined` from a
	 * tmux that did not answer with one, which is read as "assume it changed".
	 */
	readonly activity: string | undefined;
}

/** One tmux client: a terminal on screen, attached to one session. */
export interface ClientInfo {
	/** The pty it draws on, which is the terminal VS Code opened. */
	readonly tty: string;
	/** The session it is showing. */
	readonly session: string;
}

interface SessionSpec {
	readonly name: string;
	readonly root: string;
	readonly context: string;
	readonly workspaceId: string;
	readonly agentId: string;
	/**
	 * Where the first pane starts, when it is not `root` — a terminal opened
	 * in a subfolder. Checked to be a directory before anything is created.
	 */
	readonly cwd?: string;
	/**
	 * The session's own command, when the session *is* a command.
	 *
	 * Absent means tmux starts the login shell, which is what a workspace or
	 * scratch terminal is. Present means the pane dies when the command exits
	 * and takes the session with it, which is what an Agent is.
	 */
	readonly command?: AgentSessionCommand;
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
 * older spelling is decoded once and `isMarked` and `sessionMatches` stay
 * exact matches on a canonical tuple — rather than each of them growing an
 * "unless it is missing" branch that the next comparison would forget.
 *
 * The absence is not read as permission for anything: an Agent session still
 * has to carry a real id, and `none` is not one, so an agent-context session
 * with no marker stays unowned exactly as before.
 */
/**
 * A marker as read from a format expansion. DevHub never writes an empty
 * marker, so empty is how an unset one arrives — the same answer the
 * per-field `show-options` gave by returning no output at all.
 */
function markerValue(raw: string): string | undefined {
	return raw.length === 0 ? undefined : raw;
}

function agentIdMarker(raw: string | undefined): string {
	return raw === undefined ? NO_AGENT : raw;
}

/**
 * The tmux release a version names: DevHub's own build is the release plus
 * the upstream fixes it carries (`3.7c+devhub.1`, `scripts/build_tmux.py`).
 * What a server does with DevHub's commands is the release's, so a server of
 * the same release built without those fixes — the one an earlier DevHub
 * started — is still DevHub's to drive. Exported for its test.
 */
export function tmuxRelease(version: string): string {
	return version.split("+", 1)[0] ?? version;
}

/**
 * What a person is told when the terminal server DevHub was using dies: that
 * it ended unexpectedly, what went with it, and what happens next. Exported
 * for its test.
 *
 * tmux keeps no log unless its server is started with `-v`, which records
 * every byte of every pane, so the server's own last words are not here; the
 * sentence says which command saw it go.
 */
export function serverDiedDetail(
	socket: string,
	sessions: readonly string[] | undefined,
	subcommand: string,
): string {
	const MAX_NAMED = 10;
	const lost =
		sessions === undefined
			? "every session on it ended with it"
			: sessions.length === 0
				? "it held no sessions when DevHub last listed them"
				: `the ${String(sessions.length)} session(s) it held when DevHub last listed them ended with it: ${sessions.slice(0, MAX_NAMED).join(", ")}${sessions.length > MAX_NAMED ? ", …" : ""}`;
	return (
		`The tmux server on socket "${socket}" ended unexpectedly while DevHub was using it ("server exited unexpectedly", under \`${subcommand}\`); ${lost}. ` +
		"Every terminal and Agent that ran there has ended. DevHub starts a new server for what is opened next."
	);
}

/**
 * What a person is told about a running server that is not DevHub's tmux:
 * which socket, both versions, that nothing was stopped, and the one command
 * that clears it. Exported for its test.
 */
export function serverVersionMismatch(
	socket: string,
	running: string,
	expected: string,
	where: string,
	tmux: string,
): string {
	const version = running.length > 0 ? `tmux ${running}` : "another tmux";
	return (
		`The tmux server on socket "${socket}"${where} is ${version}, not DevHub's own ${expected}. ` +
		`When its sessions are done, stop it with \`${shellQuote(tmux)} -L ${socket} kill-server\` and DevHub starts its own. ` +
		"DevHub leaves it running: an earlier DevHub started it with the tmux on the PATH, most likely, and its Agents are yours to end."
	);
}

/**
 * The session records of a listing, as identities.
 *
 * A record that does not say it is a session is malformed provider output, not
 * a session to be read anyway — the same fail-closed rule the record widths
 * already carry.
 */
function sessionsFrom(records: readonly string[][]): SessionInfo[] {
	if (records.length > MAX_SESSIONS) {
		throw shapeFailure("more sessions than DevHub will read");
	}
	return records.map((record) => {
		if (record[0] !== SESSION_RECORD) {
			throw shapeFailure("a record from a listing DevHub did not ask for");
		}
		return {
			name: record[1],
			context: markerValue(record[2]),
			workspaceId: markerValue(record[3]),
			agentId: agentIdMarker(markerValue(record[4])),
			owner: markerValue(record[5]),
			activity: markerValue(record[6]),
			// Last, because it is the field whose value may itself contain a
			// newline; the record separator is what ends it either way.
			root: markerValue(record[7]),
		};
	});
}

// --- The PTY session's names and records ----------------------------------

/**
 * The session's own marker context: it is the server's, as Scratch is, and
 * no one Workspace's or Agent's.
 */
const PTY_CONTEXT = "pty";
/**
 * A PTY window's marks, window options: DevHub's id for it, the DevHub that
 * made it, its Workspace, and what it is. Their own names, never a
 * session's: a format reads an option from the pane, then the window, then
 * the session, so a window without one of the session's markers would read
 * the session's as its own.
 */
const PTY_OWNER_OPTION = "@devhub-pty-owner";
const PTY_WORKSPACE_OPTION = "@devhub-pty-workspace";
const PTY_KIND_OPTION = "@devhub-pty-kind";
/**
 * Where a terminal pane was laid out before it moved into `devhub-pty`
 * (`ptyAdoptTerminals`): its tab and that tab's tree, for the layout to
 * take it back as it was (`AdoptedTab`, `readAdoptedTab`).
 */
const PTY_FROM_OPTION = "@devhub-pty-from";
/**
 * A terminal's PTY started as the person's login shell (no command given,
 * or a pane adopted from before step 3, which was one): its own shell is
 * what runs in front while nothing else does (`PtyInfo.shell`).
 */
const PTY_SHELL_OPTION = "@devhub-pty-shell";
/**
 * A terminal's PTY whose shell runs in its Workspace's container
 * (`PtySpec.context`): written when it is made, so a terminal opened from
 * it starts there too. Absent: the machine's.
 */
const PTY_CONTEXT_OPTION = "@devhub-pty-context";
/**
 * The kinds of PTY: an Agent's CLI or GUI host, each a window of
 * `devhub-pty`; or a Workspace terminal's pane, which until DevHub lays its
 * terminals out itself (`docs/decisions/layout.md`, step 3) is a pane of
 * the Workspace's own session, marked where it is (`ptyMarkTerminal`).
 */
export type PtyWindowKind = "agent" | "agent-host" | "terminal";

/**
 * DevHub's ids: an Agent's uuid, or a terminal's page id (`r…`, what
 * `pane list` shows); either is a window name and a target word as it is.
 */
export function isPtyWindowId(id: string): boolean {
	return isUuid(id) || /^r[a-z0-9]{8}$/u.test(id);
}

/** A PTY window as a target: exactly that name, in exactly that session. */
export function ptyWindowTarget(id: string): string {
	return `=${PTY_SESSION}:=${id}`;
}

export interface PtyWindowSpec {
	readonly id: string;
	readonly kind: PtyWindowKind;
	readonly workspaceId: string;
	readonly root: string;
	readonly command?: AgentSessionCommand;
	readonly size?: { readonly cols: number; readonly rows: number };
	readonly keepAfterExit: boolean;
	/** Its title until its program sets one (`PtySpec.title`). */
	readonly title?: string;
	/** Its shell runs in the Workspace's container (`PtySpec.context`). */
	readonly context?: "container";
}

/** One PTY window as a listing reads it. */
export interface PtyWindow {
	readonly id: string;
	/** tmux's pane id (`%N`): a target for a command, never shown. */
	readonly pane: string;
	/** Undefined: from before owners. */
	readonly owner: string | undefined;
	readonly workspaceId: string;
	readonly kind: PtyWindowKind;
	readonly pid: number;
	readonly cols: number;
	readonly rows: number;
	readonly activity: string | undefined;
	readonly exited?: { readonly status?: number; readonly signal?: string };
	readonly mouse: PtyMouseModes;
	/** What runs in front, by name (`vim`), as tmux reads it. */
	readonly command: string;
	/** Its program's directory, as tmux reads it. */
	readonly cwd: string;
	/** Its terminal, as the machine names it (`/dev/pts/3`). */
	readonly tty: string;
	/** `history_size:cursor_x:cursor_y` (`PtyInfo.written`). */
	readonly written: string;
	/** The command line of what runs in front, for a terminal's PTY when `ps` said. */
	readonly argv?: string;
	readonly title: string;
	/** Where it was laid out before step 3 (`PTY_FROM_OPTION`), as written. */
	readonly from?: string;
	/** The login shell's path, for a PTY started as one (`PTY_SHELL_OPTION`). */
	readonly shell?: string;
	/** Its shell runs in its Workspace's container (`PTY_CONTEXT_OPTION`). */
	readonly context?: "container";
}

export interface PtyWindowListing {
	readonly windows: readonly PtyWindow[];
	readonly screens: ReadonlyMap<
		string,
		{ readonly screen: string; readonly title: string }
	>;
}

const PTY_WINDOW_RECORD = "pty";
const PTY_WINDOW_FIELDS = [
	PTY_WINDOW_RECORD,
	`#{${PTY_OPTION}}`,
	"#{pane_id}",
	`#{${PTY_OWNER_OPTION}}`,
	`#{${PTY_WORKSPACE_OPTION}}`,
	`#{${PTY_KIND_OPTION}}`,
	"#{pane_pid}",
	"#{window_width}",
	"#{window_height}",
	"#{window_activity}",
	"#{pane_dead}",
	"#{pane_dead_status}",
	"#{pane_dead_signal}",
	"#{mouse_any_flag}",
	"#{mouse_button_flag}",
	"#{mouse_standard_flag}",
	"#{mouse_sgr_flag}",
	"#{pane_current_command}",
	"#{pane_current_path}",
	`#{${PTY_FROM_OPTION}}`,
	// The login shell, for a PTY started as one: the server's own
	// `default-shell`, which tmux gives the pane as SHELL.
	`#{?${PTY_SHELL_OPTION},#{default-shell},}`,
	"#{pane_tty}",
	"#{history_size}:#{cursor_x}:#{cursor_y}",
	`#{${PTY_CONTEXT_OPTION}}`,
	// Last: the one a program writes.
	"#{pane_title}",
];
const PTY_WINDOW_FORMAT =
	PTY_WINDOW_FIELDS.join(FIELD_SEPARATOR) + RECORD_SEPARATOR;
const PTY_CAPTURE_FORMAT =
	[CAPTURE_RECORD, `#{${PTY_OPTION}}`, "#{pane_title}"].join(FIELD_SEPARATOR) +
	RECORD_SEPARATOR;
/** Every pane that carries DevHub's id for it: a window's, or its own. */
const PTY_MARKED_FILTER = `#{!=:#{${PTY_OPTION}},}`;
/** The guard before a screen is read: false for a window that is not there. */
const PTY_WINDOW_EXISTS_FORMAT = "#{window_name}";

/**
 * The marks a PTY window is given, as commands to follow the one that made
 * it in the same queue. No owner (`undefined`) is a window from before
 * owners, moved as it was found.
 */
function ptyWindowMarks(
	target: string,
	marks: {
		readonly id: string;
		readonly owner: string | undefined;
		readonly workspaceId: string;
		readonly kind: PtyWindowKind;
	},
): string[] {
	return [
		[PTY_OPTION, marks.id],
		...(marks.owner === undefined ? [] : [[PTY_OWNER_OPTION, marks.owner]]),
		[PTY_WORKSPACE_OPTION, marks.workspaceId],
		[PTY_KIND_OPTION, marks.kind],
		["allow-rename", "off"],
		["automatic-rename", "off"],
	]
		.flatMap(([option, value]) => [
			";",
			"set-option",
			"-w",
			"-t",
			target,
			option ?? "",
			value ?? "",
		])
		.concat([
			// The hook that says a kept PTY's end the moment it comes
			// (`machineStream.ts` reads it as `%message`): `pane-died` is a
			// window's hook, so each window is given it (a session's
			// `set-hook` sets it on one window only).
			";",
			"set-hook",
			"-w",
			"-t",
			target,
			"pane-died",
			`display-message "${PTY_DIED_MESSAGE} #{${PTY_OPTION}} #{pane_dead_status} #{pane_dead_signal}"`,
		]);
}

/**
 * The session's own options, set by the queue that makes it: its marker
 * tuple (the server's, as Scratch's), `window-size manual` (a window is the
 * size DevHub gives it), no status line (nothing draws tmux's), and the hook
 * that says a bell (`machineStream.ts` reads it as `%message`); a window's
 * end is its own hook (`ptyWindowMarks`).
 */
function ptySessionSetup(home: string): string[] {
	const options: [string, string][] = [
		[CONTEXT_OPTION, PTY_CONTEXT],
		[WORKSPACE_ID_OPTION, GLOBAL_ID],
		[ROOT_OPTION, home],
		[AGENT_ID_OPTION, NO_AGENT],
		["window-size", "manual"],
		["status", "off"],
	];
	return [
		...options.flatMap(([option, value]) => [
			";",
			"set-option",
			"-t",
			`=${PTY_SESSION}:`,
			option,
			value,
		]),
		";",
		"set-hook",
		"-t",
		`=${PTY_SESSION}:`,
		"alert-bell",
		`display-message "${PTY_BELL_MESSAGE} #{${PTY_OPTION}}"`,
	];
}

function ptyWindowsFrom(records: readonly string[]): PtyWindow[] {
	const windows: PtyWindow[] = [];
	for (const record of records) {
		const fields = record.split(FIELD_SEPARATOR);
		if (fields[0] !== PTY_WINDOW_RECORD) {
			throw shapeFailure("a record from a listing DevHub did not ask for");
		}
		if (fields.length < PTY_WINDOW_FIELDS.length) {
			throw shapeFailure("a record of the wrong width");
		}
		const id = fields[1] ?? "";
		// A window with no id of DevHub's is not one DevHub made: nothing
		// here acts on it (the sweep says it).
		if (!isPtyWindowId(id)) continue;
		const kind =
			fields[5] === "agent-host" || fields[5] === "terminal"
				? fields[5]
				: "agent";
		const dead = fields[10] === "1";
		const status = fields[11] ?? "";
		const signal = fields[12] ?? "";
		windows.push({
			id,
			pane: fields[2] ?? "",
			owner:
				fields[3] === undefined || fields[3] === "" ? undefined : fields[3],
			workspaceId: fields[4] ?? "",
			kind,
			pid: Number(fields[6]) || 0,
			cols: Number(fields[7]) || 0,
			rows: Number(fields[8]) || 0,
			activity: fields[9] === "" ? undefined : fields[9],
			...(dead
				? {
						exited: {
							...(status === "" ? {} : { status: Number(status) }),
							...(signal === "" ? {} : { signal }),
						},
					}
				: {}),
			mouse: {
				any: fields[13] === "1",
				button: fields[14] === "1",
				standard: fields[15] === "1",
				sgr: fields[16] === "1",
			},
			command: fields[17] ?? "",
			cwd: fields[18] ?? "",
			...(fields[19] === undefined || fields[19] === ""
				? {}
				: { from: fields[19] }),
			...(fields[20] === undefined || fields[20] === ""
				? {}
				: { shell: fields[20] }),
			tty: fields[21] ?? "",
			written: fields[22] ?? "",
			...(fields[23] === "container" ? { context: "container" as const } : {}),
			title: fields.slice(24).join(FIELD_SEPARATOR),
		});
	}
	const ids = new Set<string>();
	for (const window of windows) {
		if (ids.has(window.id))
			throw shapeFailure(`two PTY windows carrying one id (${window.id})`);
		ids.add(window.id);
	}
	return windows;
}

/** What one `ptyList` queue answered, in the order it was asked. */
function readPtyListing(
	output: TmuxOutput,
	wanted: readonly string[],
):
	| "absent"
	| "wrong"
	| {
			readonly sessions: readonly SessionInfo[];
			readonly windows: readonly PtyWindow[];
			readonly screens: Map<string, { screen: string; title: string }>;
			/** Which server answered (`MARKER_FORMAT`). */
			readonly serverPid: string;
	  } {
	if (!output.success && output.stdout.byteLength === 0)
		return output.noServer ? "absent" : "wrong";
	const records = splitRecords(output.stdout);
	const first = records[0]?.split(FIELD_SEPARATOR);
	if (first === undefined || first[0] !== MARKER_RECORD)
		throw shapeFailure("no marker where the marker record should be");
	if (first[1] !== PROTOCOL_VALUE) return "wrong";
	const serverPid = first[2] ?? "";
	let index = 1;
	const take = (): string[] => {
		const taken: string[] = [];
		for (; index < records.length; index += 1) {
			const record = records[index] ?? "";
			if (record === LISTED_RECORD) {
				index += 1;
				return taken;
			}
			taken.push(record);
		}
		if (output.noServer) return taken;
		throw output.refusal();
	};
	const sessionRecords = take().map((record) => record.split(FIELD_SEPARATOR));
	for (const fields of sessionRecords)
		if (fields.length !== SESSION_FIELDS.length)
			throw shapeFailure("a record of the wrong width");
	const sessions = sessionsFrom(sessionRecords);
	// A server with no session refuses the listing of every pane that comes
	// next (`SESSION_COUNT_FORMAT`): it has no window, and so no screen.
	if (!output.success && sessions.length === 0 && index === records.length)
		return { sessions, windows: [], screens: new Map(), serverPid };
	const windows = ptyWindowsFrom(take());
	const screens = new Map<string, { screen: string; title: string }>();
	if (records.length - index !== wanted.length * 2)
		throw shapeFailure("a screen for every PTY the listing asked about");
	for (const asked of wanted) {
		const header = (records[index] ?? "").split(FIELD_SEPARATOR);
		const screen = records[index + 1] ?? "";
		index += 2;
		if (header[0] !== CAPTURE_RECORD)
			throw shapeFailure("a record of the wrong width");
		// The window answered with its id, and it has to be the one asked
		// for: a window that went answers with none, and is not read.
		if (header[1] !== asked) continue;
		screens.set(asked, {
			screen,
			title: header.slice(2).join(FIELD_SEPARATOR),
		});
	}
	return { sessions, windows, screens, serverPid };
}

export function isRootMetadata(value: string): boolean {
	return (
		value.length > 0 &&
		value.length <= MAX_ROOT_METADATA_BYTES &&
		!value.includes("\0") &&
		isAbsolute(value)
	);
}

export function parseNumericPrefix(value: string): number {
	const digits = /^\d*/u.exec(value)?.[0] ?? "";
	return digits.length === 0 ? 0 : Number.parseInt(digits, 10);
}

export function isMarked(
	// The four marker fields and the name, which is all this reads. A listing
	// carries more — when the pane last wrote, for one — and none of it bears
	// on whether the session is one DevHub wrote.
	session: SessionMarking,
	expectedGlobalRoot: string,
): boolean {
	const { context, workspaceId, root, agentId } = session;
	if (
		context === undefined ||
		workspaceId === undefined ||
		root === undefined ||
		agentId === undefined
	) {
		return false;
	}
	if (context === GLOBAL_CONTEXT && workspaceId === GLOBAL_ID) {
		return (
			agentId === NO_AGENT &&
			session.name === SCRATCH_SESSION &&
			expectedGlobalRoot === root &&
			isRootMetadata(root)
		);
	}
	if (context === WORKSPACE_CONTEXT) {
		return (
			agentId === NO_AGENT &&
			isUuid(workspaceId) &&
			isRootMetadata(root) &&
			isWorkspaceSessionName(session.name, root)
		);
	}
	if (context === AGENT_CONTEXT) {
		return (
			isUuid(agentId) &&
			isUuid(workspaceId) &&
			isRootMetadata(root) &&
			session.name === agentSessionName(agentId)
		);
	}
	if (context === PTY_CONTEXT) {
		return (
			agentId === NO_AGENT &&
			workspaceId === GLOBAL_ID &&
			session.name === PTY_SESSION &&
			isRootMetadata(root)
		);
	}
	if (context === TERMINAL_CONTEXT) {
		return (
			agentId === NO_AGENT &&
			isUuid(workspaceId) &&
			isRootMetadata(root) &&
			terminalIdOfSession(session.name) !== undefined
		);
	}
	return false;
}

/**
 * How many sessions the server has, ahead of a listing of every pane: tmux
 * refuses `list-panes -a` on a server with none ("no current target" — it
 * looks for a current pane before it lists every one), and DevHub's server
 * has none before its first PTY and after its last. A refusal after a count
 * of 0 is that server's answer: no panes.
 */
const SESSION_COUNT_FORMAT = `#{server_sessions}${RECORD_SEPARATOR}`;

/**
 * Whether a refused listing of every pane is an empty server's: the server
 * answered the record that leads it, and the count it gave (field `field` of
 * that record) is 0.
 */
function emptyServerRefused(output: TmuxOutput, field: number): boolean {
	if (output.success || output.stdout.byteLength === 0) return false;
	const records = splitRecords(output.stdout);
	return (
		records.length === 1 && records[0]?.split(FIELD_SEPARATOR)[field] === "0"
	);
}

/**
 * What `ptyProcesses` reads first: the marker, the server's session count
 * (`SESSION_COUNT_FORMAT`) and its pid. Its record's name is also how a
 * Task Manager reading knows the client it ran (`taskManagerReading.ts`).
 */
export const PROCESS_SERVER_RECORD = "process-server";
const PROCESS_SERVER_FORMAT =
	[
		PROCESS_SERVER_RECORD,
		`#{${PROTOCOL_OPTION}}`,
		"#{server_sessions}",
		"#{pid}",
	].join(FIELD_SEPARATOR) + RECORD_SEPARATOR;
const PROCESS_CLIENT_RECORD = "process-client";
const PROCESS_CLIENT_FORMAT =
	[PROCESS_CLIENT_RECORD, "#{client_pid}"].join(FIELD_SEPARATOR) +
	RECORD_SEPARATOR;

/** The server's processes and its PTYs: what the Task Manager attributes by. */
export interface ServerProcesses {
	/** The server's own pid; absent when there is no server. */
	readonly serverPid: number | undefined;
	/** Every client's: DevHub's machine streams, an older build's views. */
	readonly clients: readonly number[];
	readonly windows: readonly PtyWindow[];
}

const NO_SERVER_PROCESSES: ServerProcesses = {
	serverPid: undefined,
	clients: [],
	windows: [],
};

/**
 * Read what `ptyProcesses` answered: the server's record (with its session
 * count, `sessions`), one per client, then one per PTY window
 * (`PTY_WINDOW_FORMAT`).
 */
export function parseServerProcesses(
	stdout: Buffer,
): "wrong" | (ServerProcesses & { readonly sessions: number }) {
	const records = splitRecords(stdout);
	const first = records[0]?.split(FIELD_SEPARATOR);
	if (first === undefined || first[0] !== PROCESS_SERVER_RECORD)
		throw shapeFailure("no server record where the server record should be");
	if (first[1] !== PROTOCOL_VALUE) return "wrong";
	if (records.length - 1 > MAX_PANES * 2)
		throw shapeFailure("more panes or clients than DevHub will read");
	const clients: number[] = [];
	const windows: string[] = [];
	for (const record of records.slice(1)) {
		const fields = record.split(FIELD_SEPARATOR);
		if (fields[0] !== PROCESS_CLIENT_RECORD) {
			windows.push(record);
			continue;
		}
		if (fields.length !== 2) throw shapeFailure("a record of the wrong width");
		const pid = parseNumericPrefix(fields[1] ?? "");
		if (pid > 0) clients.push(pid);
	}
	const server = parseNumericPrefix(first[3] ?? "");
	return {
		sessions: parseNumericPrefix(first[2] ?? ""),
		serverPid: server > 0 ? server : undefined,
		clients,
		windows: ptyWindowsFrom(windows),
	};
}

/**
 * The variables that have a value, which is all an environment ever is.
 *
 * `process.env` and everything derived from it can hold `undefined`, and a PTY
 * is handed a map of strings. Dropping rather than stringifying: a variable
 * whose value is the word "undefined" is a variable a shell will act on.
 */
function definedEnvironment(
	environment: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
	const defined: Record<string, string> = {};
	for (const [name, value] of Object.entries(environment)) {
		if (value !== undefined) defined[name] = value;
	}
	return defined;
}

function isUuid(value: string): boolean {
	return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(
		value,
	);
}

/**
 * `new-session -e KEY=VALUE` for each of a session's own variables.
 *
 * Sorted, so the argv a launch produces depends on what is being launched and
 * nothing else. The server's global environment — this DevHub's, stated to
 * the server before it makes a pane there (`stateServerEnvironment`) — is
 * what every pane inherits, PATH aside (`panePath`); these are the additions
 * to it: the session's origin, always, and an Agent profile's own variables
 * on top.
 */
function envArguments(
	env: Readonly<Record<string, string>> | undefined,
): string[] {
	if (!env) return [];
	const args: string[] = [];
	for (const key of Object.keys(env).sort()) {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)) throw portFailure("failed");
		const value = env[key] ?? "";
		if (value.includes("\0")) throw portFailure("failed");
		args.push("-e", `${key}=${value}`);
	}
	return args;
}

/**
 * Logical read/write exclusion for the one terminal owner.
 *
 * An ordinary operation holds a shared permit; a socket transition holds it
 * exclusively. Waiters re-check cancellation on every wake, so an abandoned
 * operation stops waiting instead of holding the transition back.
 */
class RuntimeOperationGate {
	private transitionActive = false;
	private activeOperations = 0;
	private readonly waiters = new Set<() => void>();

	private wake(): void {
		for (const waiter of [...this.waiters]) waiter();
	}

	private async wait(cancel: CancellationToken): Promise<void> {
		await new Promise<void>((resolve) => {
			const timer = setTimeout(done, POLL_INTERVAL_MS);
			function done() {
				clearTimeout(timer);
				waiters.delete(done);
				resolve();
			}
			const waiters = this.waiters;
			waiters.add(done);
		});
		cancel.check();
	}

	async acquireOperation(cancel: CancellationToken): Promise<() => void> {
		for (;;) {
			cancel.check();
			if (!this.transitionActive) {
				this.activeOperations += 1;
				let released = false;
				return () => {
					if (released) return;
					released = true;
					this.activeOperations -= 1;
					this.wake();
				};
			}
			await this.wait(cancel);
		}
	}

	async acquireTransition(cancel: CancellationToken): Promise<() => void> {
		for (;;) {
			cancel.check();
			if (!this.transitionActive && this.activeOperations === 0) {
				this.transitionActive = true;
				let released = false;
				return () => {
					if (released) return;
					released = true;
					this.transitionActive = false;
					this.wake();
				};
			}
			await this.wait(cancel);
		}
	}
}

/**
 * A file DevHub writes for one tmux invocation to read: created 0600 under a
 * name nobody else chose, on the machine tmux runs on, and removed once it has
 * been read.
 *
 * Two things are handed to tmux this way: the startup config (`-f`), and a
 * session's command (`launchScript`). Both are real product artifacts rather
 * than test scratch; the directory is a constructor input so the app can put
 * them beside its own state, and it is the machine's own (`scratchDirectory`)
 * because a path on this Mac named to a tmux across a network is a file that
 * is not there.
 */
class OneShotFile {
	private constructor(
		private readonly host: Runtime,
		readonly path: string,
	) {}

	static async create(
		host: Runtime,
		directory: string,
		prefix: string,
		text: string,
	): Promise<OneShotFile> {
		for (let attempt = 0; attempt < 8; attempt += 1) {
			const path = join(
				directory,
				`${prefix}-${process.pid}-${randomBytes(6).toString("hex")}`,
			);
			let created: boolean;
			try {
				// Exclusive create: never write through an existing path.
				created = await host.writeNewTextFile(path, text, 0o600);
			} catch (failure: unknown) {
				throw portFailure("failed", { cause: failure });
			}
			// Not a swallow: a taken name is retried, which is the loop.
			if (created) return new OneShotFile(host, path);
		}
		throw portFailure("failed");
	}

	/**
	 * Gone once this returns. `removeTree` is already silent about a path
	 * that is not there, so what it throws is a removal that did not happen,
	 * and the caller reports it (`discard`).
	 */
	async remove(): Promise<void> {
		await this.host.removeTree(this.path);
	}
}

/**
 * The most a tmux command can be, in bytes: what `tmuxCommandBytes` counts.
 *
 * A tmux client sends its command to the server as one imsg, and an imsg is
 * at most `MAX_IMSGSIZE` (16384) bytes, its 16-byte header and the 4-byte
 * `struct msg_command` included; the rest is the argv after the global
 * options, each argument with its NUL. Over it the client refuses before the
 * server sees anything: `command too long` past 16380, `failed to send
 * command` between that and this (tmux 3.7c, `client.c` and `imsg_create`;
 * measured by bisection against the tmux DevHub ships: 16364 sent, 16365
 * refused).
 *
 * So nothing whose size the person decides — a charter, a system prompt, a
 * profile's arguments — is put on a tmux command line: a session's command is
 * a file (`launchScript`), and this is the guard that says so when something
 * else is (`runTmuxSpec`).
 */
export const TMUX_COMMAND_LIMIT = 16_364;

/**
 * The most one argument of a command can be, in bytes: Linux's
 * `MAX_ARG_STRLEN`, 32 pages with the NUL (measured: 131071 runs, 131072 is
 * `Argument list too long`). macOS has no limit of its own per argument, but
 * one rule for every machine is what a host on Linux needs, and a launch
 * past it is refused before anything is started (`launchScript`) rather
 * than dying in its pane, where nothing says why.
 */
export const EXEC_ARGUMENT_LIMIT = 131_071;

/** The bytes a tmux client sends for `command` (`TMUX_COMMAND_LIMIT`). */
export function tmuxCommandBytes(command: readonly string[]): number {
	return command.reduce(
		(total, argument) => total + Buffer.byteLength(argument, "utf8") + 1,
		0,
	);
}

/**
 * The script's first line: it removes itself, and if it cannot, it says so
 * and stops rather than run with its argv left on disk.
 */
const LAUNCH_SCRIPT_REMOVE = `rm -f -- "$0" || { echo "DevHub could not remove its launch script $0, so it did not start the command" >&2; exit 1; }`;

/**
 * The start of every launch script's name: a crash's leftovers are found by
 * it (`sweepLaunchScripts`), and only this DevHub's (`launchTag`).
 */
const LAUNCH_SCRIPT_PREFIX = "devhub-launch";

/**
 * What a session's pane runs for `command`, as the script `sh` reads: it
 * removes itself, then becomes the command (`exec`), so the pane's process is
 * the command itself (a PTY's `pid`, the process tree) and nothing of its
 * argv is left on disk once it runs.
 *
 * The command means what it meant when tmux was handed it directly, which is
 * tmux's own rule (`spawn.c`): one word with no arguments is a line for the
 * pane's shell, `$SHELL -c <word>` — so a profile's `command = "mytool
 * --flag"`, `~/bin/x` or `$HOME/bin/x` is expanded as it always was — and
 * a program with arguments is exec'd as it is. The shell is the one tmux
 * gives the pane: tmux sets `SHELL` to the session's `default-shell` after
 * every other variable, so there is no second answer to which shell it is.
 * No command is the person's shell, as a login shell, as tmux starts one.
 *
 * tmux is how DevHub keeps a PTY, not a place the program is in: `TMUX` and
 * `TMUX_PANE`, which tmux sets after every other variable, are removed, so
 * a program does not take DevHub's server for one it may drive, and a
 * `tmux` typed in a terminal is the person's own.
 */
export function launchScriptText(
	command: AgentSessionCommand | undefined,
): string {
	const exec =
		command === undefined
			? `exec "$SHELL" -l`
			: command.args.length === 0
				? `exec "$SHELL" -c ${shellQuote(command.file)}`
				: `exec ${shellQuoteArgv([command.file, ...command.args])}`;
	// Each secret is read here, after the script is gone and just before the
	// program starts, from the file `profileProcess` placed it in, which is
	// deleted as it is read (`secretReaderLines`).
	const secrets = secretReaderLines(command?.secrets ?? {});
	return [
		LAUNCH_SCRIPT_REMOVE,
		...secrets,
		"unset TMUX TMUX_PANE",
		exec,
		"",
	].join("\n");
}

/**
 * A configured executable, or the sentence saying why there is none.
 *
 * The reason travels with the absence rather than being re-derived at the
 * point of failure: by the time a pane refuses to attach, the search that
 * failed is many frames away, and a refusal that cannot name it is a refusal
 * nobody can act on.
 */
export type RuntimeExecutable =
	| { readonly kind: "resolved"; readonly value: ResolvedExecutable }
	| { readonly kind: "unavailable"; readonly reason: string };

export interface TmuxTerminalRuntimeOptions {
	readonly context: RuntimeLaunchContext;
	/** DevHub's own tmux on that machine (`Runtime.tmuxProgram`); unavailable disables the runtime. */
	readonly tmux: RuntimeExecutable;
	/**
	 * What that particular tmux needs in its environment in order to be itself.
	 *
	 * A tmux DevHub shipped to a host carries its own compiled terminfo, because
	 * a statically linked ncurses has the code and no database and a bare
	 * appliance has no database either; `TERMINFO` is how it is told to read the
	 * one that travelled with it. It belongs to the executable and not to the
	 * context: another machine's tmux would need something else, which is
	 * exactly why it arrives beside the path rather than in the shared
	 * launch environment.
	 */
	readonly tmuxEnvironment?: Readonly<Record<string, string>>;
	/**
	 * The tmux version every server this runtime drives must be: the one it
	 * runs (`product.json`'s `tmuxVersion`), up to the fixes DevHub's build
	 * carries (`tmuxRelease`). A running server of another release — one an
	 * older DevHub started with the tmux on the PATH — is refused, never
	 * driven and never stopped (`ensureVersion`). Absent: any.
	 */
	readonly serverVersion?: string;
	/** The configured `runtimes.shell`; only its basename is used, for inspection. */
	readonly shell: ResolvedExecutable | undefined;
	/** The configured `runtimes.tmux_args`. Anything unsafe disables the runtime. */
	readonly tmuxArgs: readonly string[];
	/** The configured `runtimes.tmux_socket_name`. */
	readonly effectiveSocketName: string;
	/**
	 * This DevHub's owner id (`DevHubOwner`), written on every session it
	 * makes (`OWNER_OPTION`): the sweep closes only sessions that carry it.
	 */
	readonly owner: string;
	/**
	 * What this DevHub's state names now: a session from before owners that
	 * carries one of its Workspaces is this DevHub's, taken in on the first
	 * listing (`ptyList`).
	 */
	readonly named: () => StateNames;
	/**
	 * The directory holding this machine's own `devhub` command, put in front
	 * of every pane's PATH.
	 *
	 * Absent on the machine DevHub runs on, where `devhub` is already on the
	 * person's PATH and is theirs. Present on every other one, where nothing
	 * on the PATH can reach DevHub at all — see `remoteCliBinDirectory`, which
	 * derives it from the machine's `$HOME` and this DevHub's socket, so it can
	 * be stated before the file it names has been written.
	 */
	readonly paneBinDirectory?: string;
	/**
	 * Where the pane tools go on this machine (`paneTools.ts`): DevHub's
	 * `tmux` and the clipboard tools. Once they have been written, the
	 * directory goes in front of every pane's PATH, before
	 * `paneBinDirectory`.
	 */
	readonly paneTools?: { readonly directory: string };
	/**
	 * The control socket DevHub answers on here, for the clipboard tools
	 * among the pane tools on this Mac (`clipboardShims.ts`). On a host
	 * they run the `devhub` in `paneBinDirectory`, which names its own.
	 */
	readonly controlSocketPath?: string;
	readonly timeoutMs?: number;
	/**
	 * Where the files tmux reads once are written (`OneShotFile`): the
	 * bootstrap config and each session's command. On the machine tmux runs
	 * on, and DevHub's own (`Runtime.scratchDirectory`).
	 */
	readonly scratchDirectory?: string;
	/**
	 * The machine tmux runs on.
	 *
	 * One tmux server per machine, and this adapter speaks to one of them. It
	 * is a constructor argument rather than a parameter of every command
	 * because every command in a queue has to reach the same server: a
	 * `capture-pane` sent to a different machine than the `list-sessions` that
	 * named the pane is not a slower answer, it is a wrong one.
	 */
	readonly host?: Runtime;
	/**
	 * What DevHub publishes about its colour theme to every program in a pane
	 * (`DEVHUB_THEME` and the rest, `main/shell/themePublication.ts`), asked
	 * for each time it is stated. It lives in the server's *global*
	 * environment and nowhere else: a pane created later inherits it, and a
	 * session-level copy would shadow the next change.
	 */
	readonly themeEnvironment?: () => Readonly<Record<string, string>>;
	/**
	 * What names this DevHub's launch scripts on a machine other DevHubs may
	 * share (`remoteProfileTag`): the sweep of a crash's leftovers takes only
	 * its own. Absent: `local`.
	 */
	readonly launchTag?: string;
	/**
	 * Where an anomaly nobody is waiting for goes — a file DevHub could not
	 * remove, a sweep that did not run: the app's notices. `what` names the
	 * work that failed ("Removing …"). Absent: the log.
	 */
	readonly reportAnomaly?: (failure: unknown, what: string) => void;
}

const MAX_STDERR_LINE = 200;

/**
 * How much of an answer tmux is allowed to give, and what an over-long one is.
 *
 * A failure, not a truncation: what tmux answers is *identity* — a session
 * list cut off halfway is not a shorter list of sessions, it is a wrong one,
 * and DevHub would go on to act on the difference. The sentence is composed in
 * tmux's own vocabulary because tmux is the only thing this cap is ever
 * applied to.
 */
const TMUX_LIMITS: ExecLimits = {
	stdoutBytes: MAX_OUTPUT_BYTES,
	stderrBytes: MAX_STDERR_BYTES,
	overflow: {
		kind: "fail",
		failure: () => shapeFailure("more output than DevHub will read"),
	},
};

/**
 * What tmux was asked to do, in the word a diagnostic should use.
 *
 * The first word of the argv that is not a flag — `kill-session`,
 * `capture-pane`, `list-sessions`. Several commands sharing one client queue
 * are named by the first of them, which is the one that says what the queue
 * was for.
 */
export function tmuxSubcommand(args: readonly string[]): string {
	return args.find((argument) => !argument.startsWith("-")) ?? "tmux";
}

/** How long a diagnostic says DevHub waited, in seconds and without noise. */
function seconds(milliseconds: number): string {
	return String(Math.round(milliseconds / 100) / 10);
}

/**
 * tmux's last word about why it refused: one line, bounded.
 *
 * The *last* line, because tmux prints the reason it stopped last, and the
 * lines before it — a usage line, a warning out of a sourced config — describe
 * the attempt rather than the refusal.
 */
function lastStderrLine(stderr: Buffer): string | undefined {
	const said = stderr
		.toString("utf8")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	return said.at(-1)?.slice(0, MAX_STDERR_LINE);
}

/** The refusal a non-zero exit of this subcommand raises. */
export function tmuxRefusal(subcommand: string, stderr: Buffer): PortFailure {
	const said = lastStderrLine(stderr);
	return portFailure("failed", {
		detail:
			said === undefined
				? `tmux \`${subcommand}\` failed.`
				: `tmux \`${subcommand}\` failed: ${said}`,
	});
}

/**
 * A timeout, told which command fell silent and how long DevHub waited.
 *
 * Only one that has not already been described: a `timed_out` raised further
 * in — by a nested command that was already named — is its own answer and is
 * passed through unchanged, so a diagnostic names the command that actually
 * stopped answering rather than the outermost one.
 */
function tmuxSilence(
	error: unknown,
	subcommand: string,
	deadline: OperationDeadline,
): unknown {
	if (
		!(error instanceof PortFailure) ||
		error.code !== "timed_out" ||
		error.detail !== undefined
	) {
		return error;
	}
	return portFailure("timed_out", {
		cause: error,
		detail: `tmux \`${subcommand}\` did not answer within ${seconds(deadline.budgetMs)} s`,
	});
}

/**
 * One tmux command's result, with the refusal it would raise.
 *
 * The refusal is built at the one place that knows both what was asked for and
 * what tmux said about it; a throw site forty lines away knows neither. Every
 * caller reads `success` itself — a non-zero exit is sometimes an answer
 * rather than a failure (`noServer`) — and raises this when it decides the
 * exit really was a failure.
 *
 * A client that never reached a server because its socket cannot be used is
 * not a result at all: `runTmuxSpec` throws that failure instead of returning
 * one, so no caller can read it as a foreign server's answer.
 *
 * Lazy, because a refusal is rare and a `PortFailure` captures a stack.
 */
export interface TmuxOutput extends CommandOutput {
	/** The command failed because there is no server (`serverReach`). */
	readonly noServer: boolean;
	/**
	 * Of those, the server was there and went away under the command
	 * (`serverReach`'s `server_lost`).
	 */
	readonly serverLost: boolean;
	refusal(): PortFailure;
}

/**
 * One client queue that states each variable in the server's global
 * environment. Values travel as argv, never through a config file, so nothing
 * in them is parsed by tmux — except a trailing `;`, which tmux reads as the
 * end of a command in argv too and which is therefore written `\;`.
 */
export function themeEnvironmentArgs(
	environment: Readonly<Record<string, string>>,
): readonly string[] {
	return Object.keys(environment)
		.sort()
		.flatMap((name, index) => [
			...(index === 0 ? [] : [";"]),
			"set-environment",
			"-g",
			name,
			(environment[name] ?? "").replace(/;$/, "\\;"),
		]);
}

/**
 * The names `show-environment` lists (`-g`, or `-t` a session's own): one
 * variable a line, `NAME=value`,
 * or `-NAME` for one marked to be removed from what a pane gets. tmux shows
 * a newline in a value as another character, so a line is never a value's
 * second line.
 */
export function listedEnvironmentNames(listing: string): string[] {
	const names: string[] = [];
	for (const line of listing.split("\n")) {
		const entry = line.startsWith("-") ? line.slice(1) : line;
		const end = entry.indexOf("=");
		const name = end === -1 ? entry : entry.slice(0, end);
		if (name.length > 0 && !name.startsWith("-")) names.push(name);
	}
	return names;
}

/**
 * `word` as one word of a tmux configuration: in single quotes, where tmux
 * expands nothing (no `$`, no `~`, no `#{}`, no `;`), a quote written `'\''`
 * and a backslash `'\\'` outside them — inside, tmux would take one before
 * a newline for a continued line.
 */
export function tmuxConfigWord(word: string): string {
	let quoted = "'";
	for (const character of word) {
		if (character === "'") quoted += "'\\''";
		else if (character === "\\") quoted += "'\\\\'";
		else quoted += character;
	}
	return `${quoted}'`;
}

/**
 * What `source-file -` reads to make a server's global environment
 * `environment`, whole: each variable set, and each of `present` (what the
 * server holds now, `listedEnvironmentNames`) that is not in it removed.
 *
 * Read from the client's stdin, never put on its argv: the environment is
 * the person's, tokens and all, and argv is what `ps` shows anyone on the
 * machine. Nor is it bounded there by `TMUX_COMMAND_LIMIT`.
 */
export function serverEnvironmentSource(
	environment: Readonly<Record<string, string>>,
	present: readonly string[],
): string {
	const removed = [...new Set(present)]
		.filter((name) => !Object.hasOwn(environment, name))
		.sort()
		.map((name) => `set-environment -gu ${tmuxConfigWord(name)}\n`);
	const set = Object.keys(environment)
		.filter((name) => name.length > 0)
		.sort()
		.map(
			(name) =>
				`set-environment -g ${tmuxConfigWord(name)} ${tmuxConfigWord(environment[name] ?? "")}\n`,
		);
	return [...removed, ...set].join("");
}

/**
 * What `source-file -` reads to take every variable of `names` off the PTY
 * session's own environment (`sessionEnvironmentRemoved`).
 */
export function sessionEnvironmentSource(names: readonly string[]): string {
	return [...new Set(names)]
		.sort()
		.map(
			(name) =>
				`set-environment -t ${tmuxConfigWord(`=${PTY_SESSION}:`)} -u ${tmuxConfigWord(name)}\n`,
		)
		.join("");
}

/**
 * The PTY session holds no environment of its own: a session's variables
 * shadow the server's global ones in every pane made in it afterwards, and
 * `new-session -e` keeps the first pane's there — its origin, and the first
 * Agent's own variables, a profile's included — for every later pane to
 * inherit. So what `new-session` was given is taken off the session again
 * in the queue that made it; each pane is given its own (`envArguments`).
 */
function sessionEnvironmentRemoved(names: readonly string[]): string[] {
	return [...names]
		.sort()
		.flatMap((name) => [
			";",
			"set-environment",
			"-t",
			`=${PTY_SESSION}:`,
			"-u",
			name,
		]);
}

export class TmuxTerminalRuntime {
	/** This DevHub's owner id (`TmuxTerminalRuntimeOptions.owner`). */
	readonly owner: string;
	private readonly named: () => StateNames;
	private readonly context: RuntimeLaunchContext;
	private readonly tmux: RuntimeExecutable;
	private readonly tmuxOwnEnvironment: Readonly<Record<string, string>>;
	private readonly shellName: string | undefined;
	private readonly tmuxArgs: readonly string[];
	private effectiveSocket: SocketName | undefined;
	private readonly gate = new RuntimeOperationGate();
	private readonly scratchDirectory: string;
	private readonly launchTag: string;
	private readonly reportAnomaly: (failure: unknown, what: string) => void;
	/** The sweep of a crash's launch scripts, run once, before the first launch. */
	private launchScriptsSwept: Promise<void> | undefined;
	private readonly host: Runtime;
	private readonly paneBinDirectory: string | undefined;
	private readonly paneTools: TmuxTerminalRuntimeOptions["paneTools"];
	/** The pane tools written on this machine, once (`ensurePaneTools`). */
	private paneToolsWritten: Promise<boolean> | undefined;
	private paneToolsReady = false;
	private readonly controlSocketPath: string | undefined;
	/** One in-flight bring-up per socket, shared by concurrent callers. */
	private readonly serverBootstraps = new Map<SocketName, Promise<Inventory>>();
	/**
	 * The server (by socket) this DevHub has stated its environment to, by
	 * pid (`stateServerEnvironment`): a server keeps what it was told for its
	 * life, so a bring-up states it to each server once, and
	 * `publishThemeEnvironment` the theme again on a change.
	 */
	private readonly environmentStatedTo = new Map<SocketName, string>();
	private readonly serverVersion: string | undefined;
	/**
	 * The socket whose running server answered `serverVersion`.
	 *
	 * Every operation begins by checking it, and a server's version cannot
	 * change while it runs, so once is enough; a socket with no server is
	 * asked again next time, since the server DevHub then starts is its own.
	 */
	private acceptedServerOn: SocketName | undefined;
	/**
	 * The sessions each socket's server held when DevHub last listed them:
	 * what a server that dies is said to have taken with it.
	 */
	private readonly listedSessions = new Map<SocketName, readonly string[]>();
	/**
	 * The sockets whose server DevHub may itself have ended: a command that
	 * ends something (`kill-*`) is under way there, or has been and no command
	 * has succeeded there since. Ending the last session ends the server, so
	 * a server going away under a command there may be the end DevHub gave
	 * it, and is not reported as a death; a command that succeeds afterwards
	 * shows the server outlived the kill.
	 */
	private readonly endingOn = new Map<
		SocketName,
		{ underWay: number; settled: boolean }
	>();
	private readonly themeEnvironment: () => Readonly<Record<string, string>>;
	readonly timeoutMs: number;

	constructor(options: TmuxTerminalRuntimeOptions) {
		if (!isOwnerId(options.owner))
			throw new Error(`not an owner id: ${options.owner}`);
		this.owner = options.owner;
		this.named = options.named;
		this.context = options.context;
		// One unsafe argument disables the adapter rather than being filtered
		// out of it: a config that asked for something DevHub will not do must
		// not be silently reinterpreted as one that did not ask.
		const argumentsSafe = options.tmuxArgs.every(isSafeTmuxArgument);
		this.tmux = argumentsSafe
			? options.tmux
			: {
					kind: "unavailable",
					reason:
						"DevHub will not run tmux with the configured tmux_args: one of them is not an argument DevHub passes on.",
				};
		// `-u`: tmux's answers are DevHub's protocol (its separators are
		// control characters), and a tmux that finds no UTF-8 locale — a host
		// whose ssh carries none — writes each of them as `_`.
		this.tmuxArgs = argumentsSafe ? ["-u", ...options.tmuxArgs] : [];
		this.tmuxOwnEnvironment = options.tmuxEnvironment ?? {};
		this.serverVersion = options.serverVersion;
		this.shellName = options.shell?.basename;
		this.effectiveSocket = isValidSocketName(options.effectiveSocketName)
			? socketName(options.effectiveSocketName)
			: undefined;
		this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		this.scratchDirectory = options.scratchDirectory ?? tmpdir();
		this.host = options.host ?? localRuntime();
		this.paneBinDirectory = options.paneBinDirectory;
		this.paneTools = options.paneTools;
		this.controlSocketPath = options.controlSocketPath;
		this.themeEnvironment = options.themeEnvironment ?? (() => ({}));
		this.launchTag = options.launchTag ?? "local";
		this.reportAnomaly =
			options.reportAnomaly ??
			((failure, what) =>
				console.error(`[devhub] ${what} failed: ${failureText(failure)}`));
	}

	/** Which machine this adapter's tmux server is on. */
	get machine(): RuntimeId {
		return this.host.id;
	}

	/** For a sentence: `""` here, `" on <host>"` there. */
	get where(): string {
		return this.host.where;
	}

	/**
	 * What a client of this server is started as, said for the pty host to
	 * start (`Runtime.ptyPlan`): the client has to run where the server is — a
	 * `tmux -L devhub attach` on this Mac reaches nothing across a network —
	 * so the ssh hop, where there is one, is that runtime's business and not
	 * the attachment logic's.
	 */
	ptyPlan(launch: PtyLaunch): PtyPlan | undefined {
		return this.host.ptyPlan?.(launch);
	}

	/**
	 * Why this machine has no usable tmux, or nothing when it has one.
	 *
	 * `adapterAvailable` is this same question with the answer thrown away, and
	 * throwing it away is what let "DevHub cannot talk to this host at all" be
	 * drawn as three rows saying "Could not verify terminal state" — a sentence
	 * that names neither the host nor the reason. One accessor, two readers: a
	 * caller that only needs the boolean asks for the boolean, and a caller
	 * that has to *tell somebody* asks for the sentence.
	 */
	get unavailableReason(): string | undefined {
		if (this.tmux.kind === "unavailable") return this.tmux.reason;
		if (this.effectiveSocket === undefined) {
			return `DevHub has no usable tmux socket name for the terminals${this.where}.`;
		}
		return undefined;
	}

	/** True when a tmux executable and a usable socket name are both present. */
	get adapterAvailable(): boolean {
		return this.unavailableReason === undefined;
	}

	get contextHome(): string {
		return this.context.home;
	}

	get environment(): Readonly<Record<string, string | undefined>> {
		return this.context.environment;
	}

	private executable(): ResolvedExecutable {
		if (this.tmux.kind === "unavailable") {
			throw portFailure("unavailable", { detail: this.tmux.reason });
		}
		return this.tmux.value;
	}

	private socket(): SocketName {
		if (!this.effectiveSocket) throw portFailure("failed");
		return this.effectiveSocket;
	}

	/**
	 * What a person types on this machine to run `args` on DevHub's tmux
	 * server there: DevHub's own tmux, on its socket. For what DevHub says it
	 * leaves to the person (a stray session: look at it, end it).
	 */
	personCommand(args: readonly string[]): string {
		const tmux = this.tmux.kind === "resolved" ? this.tmux.value.path : "tmux";
		return [tmux, ...this.tmuxArgs, "-L", this.socket(), ...args]
			.map(shellQuote)
			.join(" ");
	}

	setEffectiveSocket(socket: SocketName): void {
		this.effectiveSocket = socket;
	}

	// --- The port surface. Each one takes the gate the Rust took. ----------

	/** A fresh read-only health probe: executable, protocol, a socket. */
	async preflight(
		requestedSocketName: SocketName,
		cancel = new CancellationToken(),
	): Promise<TerminalPreflight> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			return await this.preflightSync(requestedSocketName, cancel);
		} finally {
			release();
		}
	}

	// The transition variants below run *inside* a held transition permit, so
	// they must not take the gate again. They are the only way to touch a
	// socket that is not the effective one, which is what a socket change is.

	async transitionInspectOwnedSessions(
		socket: SocketName,
		cancel: CancellationToken,
	): Promise<TerminalOwnedSessions> {
		return this.inspectOwnedSessionsSync(socket, cancel);
	}

	async transitionCloseOwnedSession(
		socket: SocketName,
		session: OwnedSessionRecord,
		cancel: CancellationToken,
	): Promise<void> {
		return this.closeOwnedSessionSync(socket, session, cancel);
	}

	/**
	 * Exclusive access for a socket change.
	 *
	 * The caller holds this across the whole transition — inventory the old
	 * socket, adopt the new one, commit the effective name — so no ordinary
	 * operation can create a session on the socket being left behind.
	 */
	async beginTransition(cancel = new CancellationToken()): Promise<() => void> {
		return this.gate.acquireTransition(cancel);
	}

	/** Shared access, for a caller that runs its own provider work (attach). */
	async acquireOperation(cancel: CancellationToken): Promise<() => void> {
		return this.gate.acquireOperation(cancel);
	}

	/** The session list on the effective socket, for a caller holding a permit. */
	async listSessionsUnlocked(
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<SessionInfo[]> {
		return this.listSessions(this.socket(), cancel, deadline);
	}

	/**
	 * Say the colour theme again to a server that is running, after it
	 * changed: `set-environment -g`, so every pane made from now on — in any
	 * session — inherits it. Programs already running keep the environment
	 * they started with; the theme file is
	 * how those learn (`docs/window-and-pages.md`, Terminal programs).
	 *
	 * No server is started for this, and one that is not DevHub's is left
	 * alone.
	 */
	async publishThemeEnvironment(
		cancel = new CancellationToken(),
	): Promise<void> {
		if (!this.adapterAvailable) return;
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			await this.ensureVersion(socket, cancel, deadline);
			if ((await this.markerState(socket, cancel, deadline)) !== "owned") {
				return;
			}
			await this.stateThemeEnvironment(socket, cancel, deadline);
		} finally {
			release();
		}
	}

	// --- Implementation ----------------------------------------------------

	private async stateThemeEnvironment(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<void> {
		const args = themeEnvironmentArgs(this.themeEnvironment());
		if (args.length === 0) return;
		const output = await this.runTmux(
			socket,
			args,
			this.contextHome,
			cancel,
			deadline,
		);
		if (!output.success && !output.noServer) throw output.refusal();
	}

	/**
	 * Make the server's global environment this DevHub's (`serverEnvironment`),
	 * whole: what a server started now would hold.
	 *
	 * A server outlives the DevHub that started it, and its global environment
	 * is that DevHub's, read when it started. Every pane made later is given
	 * it — everything but PATH, which is the client's (`panePath`), and the
	 * session's own `-e` variables — so a login environment that was broken
	 * then (`loginEnvironment.ts`: a version manager's variables missing, say)
	 * stayed broken in every Agent and terminal started after DevHub was
	 * started again to fix it. Stated here, before any pane this DevHub makes
	 * on the server, a pane gets this DevHub's environment. What runs already
	 * keeps its own: a terminal the person has open is left as it is.
	 *
	 * A session's own variables shadow the global ones, so the PTY session's
	 * are taken off with it: what `new-session -e` kept there, and the
	 * `update-environment` ones (`SSH_AUTH_SOCK` among them), which tmux sets
	 * on the session again from each client that attaches — this DevHub's.
	 */
	private async stateServerEnvironment(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<void> {
		const listing = await this.runTmux(
			socket,
			["show-environment", "-g"],
			this.contextHome,
			cancel,
			deadline,
		);
		if (!listing.success) {
			if (listing.noServer) return;
			throw listing.refusal();
		}
		// The PTY session's own variables, which shadow the global ones: an
		// earlier DevHub's, kept by `new-session -e` (`sessionEnvironmentRemoved`).
		// No session yet: nothing to take off.
		const session = await this.runTmux(
			socket,
			["show-environment", "-t", `=${PTY_SESSION}:`],
			this.contextHome,
			cancel,
			deadline,
		);
		const source =
			serverEnvironmentSource(
				this.serverEnvironment(),
				listedEnvironmentNames(listing.stdout.toString("utf8")),
			) +
			(session.success
				? sessionEnvironmentSource(
						listedEnvironmentNames(session.stdout.toString("utf8")),
					)
				: "");
		const output = await this.runTmux(
			socket,
			["source-file", "-"],
			this.contextHome,
			cancel,
			deadline,
			Buffer.from(source, "utf8"),
		);
		if (!output.success && !output.noServer) throw output.refusal();
	}

	private async preflightSync(
		requestedSocketName: SocketName,
		cancel: CancellationToken,
	): Promise<TerminalPreflight> {
		const deadline = OperationDeadline.in(this.timeoutMs);
		await this.ensureVersion(requestedSocketName, cancel, deadline);
		const { marker, sessions } = await this.inventory(
			requestedSocketName,
			cancel,
			deadline,
		);
		if (marker === "absent") {
			return terminalPreflight(requestedSocketName, "target_absent", 0, 0);
		}
		if (marker === "wrong") {
			return terminalPreflight(requestedSocketName, "wrong_marker", 0, 0);
		}
		const owned = sessions.filter((session) =>
			isMarked(session, this.contextHome),
		).length;
		const unknown = Math.max(0, sessions.length - owned);
		return terminalPreflight(
			requestedSocketName,
			owned === 0 ? "target_devhub_empty" : "marked_sessions",
			owned,
			unknown,
		);
	}

	// --- Agents ------------------------------------------------------------

	// --- Pane terminals ----------------------------------------------------

	/** Every pane of every pane terminal on this machine's effective socket. */
	/**
	 * The server's pid, every client's, and this DevHub's PTY windows, in
	 * one tmux client — what the Task Manager attributes processes by.
	 *
	 * No server is nothing on it, not a failure.
	 */
	async ptyProcesses(
		cancel = new CancellationToken(),
	): Promise<ServerProcesses> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			const output = await this.runTmux(
				this.socket(),
				[
					"display-message",
					"-p",
					PROCESS_SERVER_FORMAT,
					";",
					"list-clients",
					"-F",
					PROCESS_CLIENT_FORMAT,
					";",
					"list-panes",
					"-a",
					"-f",
					PTY_MARKED_FILTER,
					"-F",
					PTY_WINDOW_FORMAT,
				],
				this.contextHome,
				cancel,
				OperationDeadline.in(this.timeoutMs),
			);
			if (!output.success && output.stdout.byteLength === 0) {
				if (output.noServer) return NO_SERVER_PROCESSES;
				throw output.refusal();
			}
			const read = parseServerProcesses(output.stdout);
			if (read === "wrong") throw portFailure("conflict");
			// A listing of the panes refused after a count of 0 is an empty
			// server's (`SESSION_COUNT_FORMAT`): no window.
			if (!output.success && read.sessions !== 0) throw output.refusal();
			return {
				serverPid: read.serverPid,
				clients: read.clients,
				windows: read.windows.filter(
					(window) => window.owner === this.owner || window.owner === undefined,
				),
			};
		} finally {
			release();
		}
	}

	// --- The PTY session (`devhub-pty`) -------------------------------------
	//
	// Every PTY behind the PTY server (`pty/ptyServer.ts`) is one window of
	// one session per server, `devhub-pty`, named by DevHub's id for it and
	// carrying that id, its owner, its Workspace and its kind as window
	// options (`PTY_WINDOW_OPTIONS`). The session is `window-size manual`:
	// a window is the size DevHub gives it, whatever client is attached, and
	// each is drawn on its own (`pty/tmux/machineStream.ts`). tmux has no say
	// in where anything is drawn, and no window's layout is ever split.
	//
	// The session is no DevHub's: a host reached by two Macs, or a Mac with
	// two DevHubs on one server, has one, and each window says whose it is.
	// It goes when its last window does and is made again by the next spawn.

	/**
	 * Start one PTY: its window, made, marked and read back by one client
	 * queue (so it is never seen half-owned), after one look at the server
	 * (`ptyLook`). Two tmux clients for a server that is up.
	 */
	async ptySpawn(
		spec: PtyWindowSpec,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (!isPtyWindowId(spec.id)) throw portFailure("failed");
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			await this.ensureVersion(socket, cancel, deadline);
			// One look says everything the start is decided on: the server is
			// DevHub's (its marker), no PTY has this id, and whether the
			// session is there. A server not up, or one this DevHub has not
			// stated its environment to, is brought up first (`ensureServer`) and
			// looked at again.
			let seen = readPtyListing(
				await this.ptyLook(socket, [], cancel, deadline),
				[],
			);
			if (seen === "wrong") throw portFailure("conflict");
			if (
				seen === "absent" ||
				seen.serverPid === "" ||
				this.environmentStatedTo.get(socket) !== seen.serverPid
			) {
				await this.ensureServer(socket, cancel, deadline);
				seen = readPtyListing(
					await this.ptyLook(socket, [], cancel, deadline),
					[],
				);
				if (typeof seen !== "object") throw portFailure("conflict");
			}
			await this.checkPtyRoot(spec.root);
			if (seen.windows.some((window) => window.id === spec.id)) {
				throw portFailure("conflict", {
					detail: `A PTY ${spec.id} is already there: DevHub never takes one over by its id`,
				});
			}
			const variables = {
				...this.ptyEnvironment(spec),
				...spec.command?.env,
			};
			const environment = envArguments(variables);
			const launch = await this.launchScript(spec.command);
			const program = ["--", ...launch.argv];
			const target = ptyWindowTarget(spec.id);
			const marks = [
				...ptyWindowMarks(target, {
					id: spec.id,
					owner: this.owner,
					workspaceId: spec.workspaceId,
					kind: spec.kind,
				}),
				// A terminal started as the login shell: its own shell is
				// what runs in front while nothing else does.
				...(spec.kind === "terminal" && spec.command === undefined
					? [";", "set-option", "-w", "-t", target, PTY_SHELL_OPTION, "1"]
					: []),
				...(spec.context === undefined
					? []
					: [
							";",
							"set-option",
							"-w",
							"-t",
							target,
							PTY_CONTEXT_OPTION,
							spec.context,
						]),
				// Kept after its program: its screen stays what the program
				// wrote, with no "Pane is dead" line of tmux's (`term run` reads
				// it as the output); how it ended is read from the PTY.
				...(spec.keepAfterExit
					? [
							";",
							"set-option",
							"-w",
							"-t",
							target,
							"remain-on-exit",
							"on",
							";",
							"set-option",
							"-p",
							"-t",
							target,
							"remain-on-exit-format",
							"",
						]
					: []),
				// An Agent's pane starts with no title at all
				// (`agent/activity.ts`): an empty title is one that has not
				// spoken. A terminal given one starts with it.
				";",
				"select-pane",
				"-t",
				target,
				"-T",
				spec.title ?? "",
				...(spec.size === undefined
					? []
					: [
							";",
							"resize-window",
							"-t",
							target,
							"-x",
							String(spec.size.cols),
							"-y",
							String(spec.size.rows),
						]),
			];
			// After the making and its marks, in the same queue: that it was
			// made (`created`), then every PTY window, to read it back from.
			const readBack = [
				";",
				"display-message",
				"-p",
				LISTED_FORMAT,
				";",
				"list-panes",
				"-a",
				"-f",
				PTY_MARKED_FILTER,
				"-F",
				PTY_WINDOW_FORMAT,
			];
			const window = [
				"new-window",
				"-d",
				"-t",
				`=${PTY_SESSION}:`,
				"-n",
				spec.id,
				"-c",
				spec.root,
				...environment,
				...program,
				...marks,
				...readBack,
			];
			const session = [
				"new-session",
				"-d",
				"-s",
				PTY_SESSION,
				"-n",
				spec.id,
				"-c",
				spec.root,
				...environment,
				...program,
				...ptySessionSetup(this.contextHome),
				...sessionEnvironmentRemoved(Object.keys(variables)),
				...marks,
				...readBack,
			];
			let output: TmuxOutput;
			// Whether the queue got past the making: nothing before the
			// record prints, so it is the first, or not there.
			const created = () => splitRecords(output.stdout)[0] === LISTED_RECORD;
			try {
				const there = seen.sessions.some(
					(session) => session.name === PTY_SESSION,
				);
				output = await this.runTmux(
					socket,
					there ? window : session,
					this.contextHome,
					cancel,
					deadline,
				);
				// Another DevHub made the session between the look and the
				// create: the window goes into the one it made.
				if (
					!output.success &&
					!there &&
					/duplicate session/u.test(output.stderr.toString("utf8"))
				) {
					output = await this.runTmux(
						socket,
						window,
						this.contextHome,
						cancel,
						deadline,
					);
				}
			} catch (failure: unknown) {
				await this.settleLaunch(
					launch,
					await this.ptyTaken(socket, spec.id, cancel),
				);
				throw failure;
			}
			if (!created()) {
				await this.settleLaunch(
					launch,
					await this.ptyTaken(socket, spec.id, cancel),
				);
				if (output.success) throw shapeFailure("no record of the PTY's making");
				throw output.refusal();
			}
			// Read back in the queue that made it. A listing refused here is
			// a server whose last window went (`ptyWindows`): no window.
			const made = ptyWindowsFrom(splitRecords(output.stdout).slice(1)).find(
				(window) => window.id === spec.id,
			);
			// A program that exited at once took its window with it: a PTY
			// that did not start, not one to hand out.
			if (
				made === undefined ||
				made.owner !== this.owner ||
				made.workspaceId !== spec.workspaceId
			) {
				throw portFailure("conflict");
			}
		} finally {
			release();
		}
	}

	/** Run a PTY's command again in its window, which stays listed. */
	async ptyRespawn(
		spec: PtyWindowSpec,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (spec.command === undefined) throw portFailure("failed");
		const command = spec.command;
		await this.ptyOperation(spec.id, cancel, async (run, window, socket) => {
			if (window.workspaceId !== spec.workspaceId)
				throw portFailure("conflict");
			await this.checkPtyRoot(spec.root);
			// A restart can be the first pane this DevHub makes on a server an
			// earlier DevHub started: the server is told this DevHub's
			// environment first, as for a spawn (`stateServerEnvironment`).
			await this.ensureServer(
				socket,
				cancel,
				OperationDeadline.in(this.timeoutMs),
			);
			const environment = envArguments({
				...this.ptyEnvironment(spec),
				...command.env,
			});
			const launch = await this.launchScript(command);
			const target = ptyWindowTarget(spec.id);
			const taken = async (): Promise<boolean | undefined> => {
				const now = (
					await this.ptyWindows(
						socket,
						cancel,
						OperationDeadline.in(this.timeoutMs),
					).catch(() => undefined)
				)?.find((one) => one.id === spec.id);
				return now === undefined ? undefined : now.pid !== window.pid;
			};
			let output: TmuxOutput;
			try {
				output = await run([
					"respawn-pane",
					"-k",
					"-t",
					target,
					"-c",
					spec.root,
					...environment,
					"--",
					...launch.argv,
					";",
					"select-pane",
					"-t",
					target,
					"-T",
					spec.title ?? "",
				]);
			} catch (failure: unknown) {
				await this.settleLaunch(launch, await taken());
				throw failure;
			}
			if (!output.success) {
				await this.settleLaunch(launch, await taken());
				throw output.refusal();
			}
		});
	}

	/**
	 * Every PTY window this DevHub may act on (its own, and those from
	 * before owners), and the screens asked for, from one client queue: the
	 * listing, then each screen behind a guard.
	 * A window from the session an Agent had before `devhub-pty` that this
	 * DevHub made is moved in first (`ptyAdoptSessions`), its program running on.
	 * A terminal's command line in front (`argv`) is read only when `argv`
	 * asks for it: it costs two `ps` runs a listing, and only what a pane
	 * says it runs (`pane list`) reads it — not the rounds that only ask what
	 * is alive or working.
	 */
	async ptyList(
		screensOf: readonly string[],
		cancel = new CancellationToken(),
		argv = false,
	): Promise<PtyWindowListing> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			await this.ensureVersion(socket, cancel, deadline);
			const wanted = screensOf
				.filter(isPtyWindowId)
				.slice(0, MAX_CAPTURES_PER_ROUND);
			const read = () => this.ptyLook(socket, wanted, cancel, deadline);
			let answer = readPtyListing(await read(), wanted);
			if (answer === "absent") return { windows: [], screens: new Map() };
			if (answer === "wrong") throw portFailure("conflict");
			// What is this DevHub's and not yet in `devhub-pty` is taken in
			// here, on the listing every reading starts from, so nothing reads
			// such a session as gone first. One taking-in at a time, on a
			// listing read inside it: two listings at once both saw the same
			// session, and the second moved what the first had moved.
			if (this.toTakeIn(answer.sessions) !== undefined) {
				await this.oneAtATime(async () => {
					const fresh = readPtyListing(await read(), wanted);
					if (typeof fresh !== "object") return;
					const taking = this.toTakeIn(fresh.sessions);
					if (taking === undefined) return;
					if (taking.terminals.length > 0)
						await this.ptyAdoptTerminals(
							socket,
							taking.terminals,
							cancel,
							deadline,
						);
					if (taking.agents.length > 0)
						await this.ptyAdoptSessions(
							socket,
							taking.agents,
							cancel,
							deadline,
						);
				});
				answer = readPtyListing(await read(), wanted);
				if (answer === "absent") return { windows: [], screens: new Map() };
				if (answer === "wrong") throw portFailure("conflict");
			}
			const windows = answer.windows.filter(
				(window) => window.owner === this.owner || window.owner === undefined,
			);
			// A terminal's command line is what `pane list` says it runs.
			const inFront = argv
				? await this.foregroundArgs(
						windows
							.filter((window) => window.kind === "terminal")
							.map((window) => window.pid),
						cancel,
						deadline,
					)
				: undefined;
			return {
				windows: windows.map((window) => {
					const line =
						window.kind === "terminal" ? inFront?.get(window.pid) : undefined;
					return line === undefined ? window : { ...window, argv: line };
				}),
				screens: answer.screens,
			};
		} finally {
			release();
		}
	}

	/**
	 * The sessions of `sessions` this DevHub takes into `devhub-pty`, by kind;
	 * undefined when there are none. This DevHub's are what it made, and
	 * what a build from before owners made in one of its Workspaces (ids its
	 * state minted). An Agent's session is that Agent again when the state
	 * names the Agent (or it is this DevHub's own); one from before owners
	 * whose Agent the state no longer names — a build that read it as ended
	 * dropped the row — runs on as a terminal of its Workspace, never closed
	 * for being unnamed.
	 */
	private toTakeIn(sessions: readonly SessionInfo[]):
		| {
				readonly agents: readonly SessionInfo[];
				readonly terminals: readonly SessionInfo[];
		  }
		| undefined {
		const named = this.named();
		const ours = sessions.filter(
			(session) =>
				isMarked(session, this.contextHome) &&
				(session.owner === this.owner ||
					(session.owner === undefined &&
						session.workspaceId !== undefined &&
						named.workspaces.has(session.workspaceId))),
		);
		const agents = ours.filter(
			(session) =>
				session.context === AGENT_CONTEXT &&
				(session.owner === this.owner ||
					(session.agentId !== undefined && named.agents.has(session.agentId))),
		);
		const terminals = ours.filter(
			(session) =>
				session.workspaceId !== undefined &&
				(session.context === WORKSPACE_CONTEXT ||
					session.context === TERMINAL_CONTEXT ||
					(session.context === AGENT_CONTEXT && !agents.includes(session))),
		);
		return agents.length === 0 && terminals.length === 0
			? undefined
			: { agents, terminals };
	}

	/** The taking-in under way, which the next one waits for (`ptyList`). */
	private takingIn: Promise<void> = Promise.resolve();

	private oneAtATime(step: () => Promise<void>): Promise<void> {
		const next = this.takingIn.then(step, step);
		this.takingIn = next.catch(() => undefined);
		return next;
	}

	/**
	 * Every PTY window on the server, whoever's: what the sweep decides on
	 * (`sessionSweep.ts`), as `markedSessions` is for sessions.
	 */
	async ptyWindowsAll(
		cancel = new CancellationToken(),
	): Promise<readonly PtyWindow[]> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			await this.ensureVersion(socket, cancel, deadline);
			const marker = await this.markerState(socket, cancel, deadline);
			if (marker === "absent") return [];
			if (marker === "wrong") throw portFailure("conflict");
			return await this.ptyWindows(socket, cancel, deadline);
		} finally {
			release();
		}
	}

	/**
	 * Move Agents' sessions from before `devhub-pty` into it: each one's
	 * pane becomes a window of its own, its process and its screen as they
	 * were (`break-pane` keeps both), marked as a PTY of the same id and the
	 * owner, this DevHub's; the session, empty, ends by itself. Only sessions
	 * whose marker tuple is an Agent's; `ptyList` decides whose (this
	 * DevHub's own, and those from before owners whose Agent its state names).
	 */
	async ptyAdoptSessions(
		socket: SocketName,
		sessions: readonly SessionInfo[],
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<void> {
		for (const session of sessions) {
			if (session.context !== AGENT_CONTEXT || session.agentId === undefined)
				continue;
			if (!isPtyWindowId(session.agentId)) continue;
			const id = session.agentId;
			const panes = await this.runTmux(
				socket,
				[
					"list-panes",
					"-s",
					"-t",
					`=${session.name}`,
					"-F",
					`#{pane_id}${FIELD_SEPARATOR}#{${AGENT_ID_OPTION}}`,
				],
				this.contextHome,
				cancel,
				deadline,
			);
			if (!panes.success) throw panes.refusal();
			const rows = parseCapture(panes.stdout)
				.split("\n")
				.filter((line) => line.length > 0)
				.map((line) => line.split(FIELD_SEPARATOR));
			// One pane, its session's Agent's: anything else is not an
			// Agent's session as DevHub made it, and is left as it is.
			if (rows.length !== 1 || rows[0]?.[1] !== id) {
				this.reportAnomaly(
					new Error(`${session.name} has ${String(rows.length)} panes`),
					`Moving ${session.name} into ${PTY_SESSION}${this.where}: it is not one Agent's pane, so it was left where it is`,
				);
				continue;
			}
			const pane = rows[0][0] ?? "";
			const there = await this.ptySessionThere(socket, cancel, deadline);
			const target = ptyWindowTarget(id);
			const marks = ptyWindowMarks(target, {
				id,
				// Taken in as this DevHub's, one from before owners included.
				owner: this.owner,
				workspaceId: session.workspaceId ?? "",
				kind: "agent",
			});
			const moved = await this.runTmux(
				socket,
				there
					? [
							"break-pane",
							"-d",
							"-s",
							pane,
							"-t",
							`=${PTY_SESSION}:`,
							"-n",
							id,
							...marks,
						]
					: // No `devhub-pty` yet: the session becomes it, so no
						// window is ever made to start one.
						[
							"rename-session",
							"-t",
							`=${session.name}`,
							PTY_SESSION,
							";",
							"rename-window",
							"-t",
							`=${PTY_SESSION}:`,
							id,
							...ptySessionSetup(this.contextHome),
							...marks,
						],
				this.contextHome,
				cancel,
				deadline,
			);
			if (!moved.success) throw moved.refusal();
		}
	}

	/**
	 * Move Workspace terminals from before step 3 into `devhub-pty`: each
	 * pane of a `ws-` session (or of an Agent's side terminal, a `tm-`
	 * session, which comes as tabs of its Workspace's) becomes a window of
	 * its own, its process and
	 * its screen as they were (`break-pane`), a terminal PTY of the
	 * Workspace with the id it was given (`@devhub-pty`, from `pane`/`term`)
	 * or a new one, and with where it was (`PTY_FROM_OPTION`): its tab, in
	 * order, and the tab's tree read from tmux's `#{window_layout}`
	 * (`model/tmuxWindowLayout.ts`), which the layout takes back
	 * (`main/pane/treeLayout.ts`). The session, empty, ends by itself. A
	 * window whose layout does not read is said, and its panes come as tabs.
	 */
	private async ptyAdoptTerminals(
		socket: SocketName,
		sessions: readonly SessionInfo[],
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<void> {
		const taken = new Set(
			(await this.ptyWindows(socket, cancel, deadline)).map((one) => one.id),
		);
		for (const session of sessions) {
			const listed = await this.runTmux(
				socket,
				[
					"list-panes",
					"-s",
					"-t",
					`=${session.name}`,
					"-F",
					[
						"#{window_index}",
						"#{window_active}",
						"#{window_zoomed_flag}",
						"#{window_layout}",
						"#{pane_id}",
						"#{pane_active}",
						`#{${PTY_OPTION}}`,
					].join(FIELD_SEPARATOR),
				],
				this.contextHome,
				cancel,
				deadline,
			);
			if (!listed.success) throw listed.refusal();
			const rows = parseCapture(listed.stdout)
				.split("\n")
				.filter((line) => line.length > 0)
				.map((line) => line.split(FIELD_SEPARATOR));
			const ids = new Map<string, string>();
			for (const row of rows) {
				const pane = row[4] ?? "";
				const marked = row[6] ?? "";
				const id =
					/^r[a-z0-9]{8}$/u.test(marked) && !taken.has(marked)
						? marked
						: mintPageId();
				taken.add(id);
				ids.set(pane, id);
			}
			const windows = [...new Set(rows.map((row) => row[0] ?? ""))];
			const from = new Map<string, string>();
			for (const [order, index] of windows.entries()) {
				const panes = rows.filter((row) => row[0] === index);
				const first = panes[0];
				if (first === undefined) continue;
				const root = readTmuxLayout(first[3] ?? "", (n) =>
					ids.get(`%${String(n)}`),
				);
				if (root === undefined) {
					this.reportAnomaly(
						new Error(`window ${index} of ${session.name}: ${first[3] ?? ""}`),
						`Moving ${session.name} into ${PTY_SESSION}${this.where}: a window's layout did not read, so its panes come back as tabs of their own`,
					);
					continue;
				}
				const focused = ids.get(
					(panes.find((row) => row[5] === "1") ?? first)[4] ?? "",
				);
				if (focused === undefined) continue;
				const tab: AdoptedTab = {
					group: session.name,
					order,
					active: first[1] === "1",
					focused,
					...(first[2] === "1" ? { zoomed: focused } : {}),
					root,
				};
				for (const row of panes) from.set(row[4] ?? "", JSON.stringify(tab));
			}
			for (const row of rows) {
				const pane = row[4] ?? "";
				const id = ids.get(pane) ?? "";
				const there = await this.ptySessionThere(socket, cancel, deadline);
				const target = ptyWindowTarget(id);
				const hint = from.get(pane);
				const moved = await this.runTmux(
					socket,
					[
						...(there
							? []
							: // No `devhub-pty` yet: the session becomes it, and
								// its panes are broken out inside it.
								[
									"rename-session",
									"-t",
									`=${session.name}`,
									PTY_SESSION,
									...ptySessionSetup(this.contextHome),
									";",
								]),
						"break-pane",
						"-d",
						"-s",
						pane,
						"-t",
						`=${PTY_SESSION}:`,
						"-n",
						id,
						...ptyWindowMarks(target, {
							id,
							owner: this.owner,
							workspaceId: session.workspaceId ?? "",
							kind: "terminal",
						}),
						// A Workspace's pane from before step 3 was its login shell.
						";",
						"set-option",
						"-w",
						"-t",
						target,
						PTY_SHELL_OPTION,
						"1",
						...(hint === undefined
							? []
							: [";", "set-option", "-w", "-t", target, PTY_FROM_OPTION, hint]),
					],
					this.contextHome,
					cancel,
					deadline,
				);
				if (!moved.success) throw moved.refusal();
			}
		}
	}

	/** Give a PTY window from before owners this DevHub's id (the sweep's adopt). */
	async ptyAdoptWindow(
		id: string,
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.ptyOperation(
			id,
			cancel,
			async (run, window) => {
				if (window.owner !== undefined) {
					if (window.owner === this.owner) return;
					throw portFailure("conflict");
				}
				const output = await run([
					"set-option",
					"-w",
					"-t",
					ptyWindowTarget(id),
					PTY_OWNER_OPTION,
					this.owner,
				]);
				if (!output.success) throw output.refusal();
			},
			{ anyOwner: true },
		);
	}

	/**
	 * Send to a PTY: `compose` is given what the window says of its program
	 * (its mouse modes) and answers the commands, each a `send-keys` or
	 * buffer command whose target is filled in here. The window's id and
	 * owner are read first, in the same held permit: a keystroke typed into
	 * the wrong program cannot be taken back.
	 */
	async ptySend(
		id: string,
		compose: (window: PtyWindow) => readonly (readonly string[])[],
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.ptyOperation(id, cancel, async (run, window) => {
			const target = window.pane;
			for (const words of compose(window)) {
				const filled = words.map((word) =>
					word === PTY_TARGET ? target : word,
				);
				const sent = await run(filled);
				if (!sent.success) throw sent.refusal();
			}
		});
	}

	async ptyResize(
		id: string,
		cols: number,
		rows: number,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (!(cols > 0 && rows > 0 && cols <= 10_000 && rows <= 10_000))
			throw portFailure("failed");
		await this.ptyOperation(id, cancel, async (run, window) => {
			const output = await run([
				"resize-window",
				"-t",
				window.pane,
				"-x",
				String(Math.floor(cols)),
				"-y",
				String(Math.floor(rows)),
			]);
			if (!output.success) throw output.refusal();
		});
	}

	/** The window's program, as the listing reads it (its pid, its size). */
	async ptyWindow(
		id: string,
		cancel = new CancellationToken(),
	): Promise<PtyWindow> {
		return this.ptyOperation(id, cancel, (_run, window) =>
			Promise.resolve(window),
		);
	}

	/**
	 * End one PTY and everything its program started (`processTree.ts`): a
	 * background job in a group of its own does not get tmux's hang-up. One
	 * already gone is not a failure; one by that id that is another DevHub's
	 * is a conflict. The window is read again just before the kill.
	 */
	async ptyKill(id: string, cancel = new CancellationToken()): Promise<void> {
		if (!isPtyWindowId(id)) throw portFailure("failed");
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			await this.ensureVersion(socket, cancel, deadline);
			const marker = await this.markerState(socket, cancel, deadline);
			if (marker === "absent") return;
			if (marker === "wrong") throw portFailure("conflict");
			const window = (await this.ptyWindows(socket, cancel, deadline)).find(
				(one) => one.id === id,
			);
			if (window === undefined) return;
			if (window.owner !== undefined && window.owner !== this.owner)
				throw portFailure("conflict", {
					detail: `PTY ${id} is another DevHub's (${window.owner}), so this DevHub does not end it`,
				});
			// A kept PTY whose program has ended has no process to read a
			// tree from: its pane is all there is to end.
			const tree =
				window.pid > 0 && window.exited === undefined
					? await this.treeOf([window.pid], id, cancel)
					: [];
			const recheck = (await this.ptyWindows(socket, cancel, deadline)).find(
				(one) => one.id === id,
			);
			if (recheck === undefined) return;
			if (recheck.pane !== window.pane) throw portFailure("conflict");
			const output = await this.runTmux(
				socket,
				["kill-pane", "-t", recheck.pane],
				this.contextHome,
				cancel,
				deadline,
			);
			if (!output.success) throw output.refusal();
			await this.reapTree(tree, cancel);
		} finally {
			release();
		}
	}

	/** A PTY's whole state, for a fresh engine (`pty/tmux/restore.ts`). */
	async ptySnapshot(
		id: string,
		history: number,
		cancel = new CancellationToken(),
	): Promise<{
		readonly fields: readonly string[];
		readonly lines: readonly string[];
	}> {
		return this.ptyOperation(id, cancel, async (run, window) => {
			const state = await run([
				"display-message",
				"-p",
				"-t",
				window.pane,
				PANE_STATE_FIELDS.join(FIELD_SEPARATOR),
			]);
			if (!state.success) throw state.refusal();
			const fields =
				parseCapture(state.stdout).split("\n")[0]?.split(FIELD_SEPARATOR) ?? [];
			const alternate = fields[PANE_STATE.alternate] === "1";
			const capture = await run([
				"capture-pane",
				"-p",
				"-e",
				"-N",
				"-t",
				window.pane,
				"-S",
				String(alternate ? 0 : -Math.max(0, Math.floor(history))),
			]);
			if (!capture.success) throw capture.refusal();
			const lines = parseCapture(capture.stdout).split("\n");
			if (lines.at(-1) === "") lines.pop();
			return { fields, lines };
		});
	}

	/**
	 * A PTY's screen, its last `lines` or all it has, wrapped lines joined:
	 * plain, or `styled` with the escape sequences that draw its colours;
	 * and its title.
	 */
	async ptyText(
		id: string,
		range: "screen" | "all" | { readonly lines: number },
		styled: boolean,
		cancel = new CancellationToken(),
	): Promise<{ readonly screen: string; readonly title: string }> {
		return this.ptyOperation(id, cancel, async (run, window) => {
			const capture = await run([
				"capture-pane",
				"-p",
				"-J",
				...(styled ? ["-e"] : []),
				"-t",
				window.pane,
				...(range === "screen"
					? []
					: range === "all"
						? ["-S", "-"]
						: ["-S", String(-Math.max(1, Math.floor(range.lines)))]),
			]);
			if (!capture.success) throw capture.refusal();
			return { screen: parseCapture(capture.stdout), title: window.title };
		});
	}

	/**
	 * Send `signal` (`INT`, `TERM`, …) to the process group in front of a
	 * pane's terminal: the leader `ps` names for the pane's own process
	 * (`tpgid`), never the shell's group when something else is in front.
	 */
	async signalForeground(
		panePid: number,
		signal: string,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (!/^[A-Z]+$/u.test(signal) || !(panePid > 0))
			throw portFailure("failed");
		const deadline = OperationDeadline.in(this.timeoutMs);
		const run = (argv: readonly string[]) =>
			this.host.exec({
				argv: [...argv],
				cwd: this.contextHome,
				env: this.tmuxEnvironment(),
				deadline,
				cancel,
				limits: TMUX_LIMITS,
			});
		const ps = await run(["ps", "-o", "tpgid=", "-p", String(panePid)]);
		const group = Number(ps.stdout.toString("utf8").trim());
		if (ps.code !== 0 || !(group > 0))
			throw new Error(
				`the pane's process ${String(panePid)} has no terminal group in front`,
			);
		const kill = await run(["kill", "-s", signal, "--", `-${String(group)}`]);
		if (kill.code !== 0)
			throw new Error(
				`kill -s ${signal} -${String(group)}: ${kill.stderr.toString("utf8").trim()}`,
			);
	}

	/**
	 * What each pane's terminal runs in front, by the pane's pid: the leader
	 * of its foreground process group (`ssh prod`, not the shell under it).
	 * Best effort: a `ps` that does not answer says nothing.
	 */
	private async foregroundArgs(
		pids: readonly number[],
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<Map<number, string>> {
		const found = new Map<number, string>();
		const ps = async (
			fields: string,
			of: readonly number[],
		): Promise<Map<number, string>> => {
			if (of.length === 0) return new Map();
			const answer = await this.host.exec({
				argv: ["ps", "-ww", "-o", fields, "-p", of.join(",")],
				cwd: this.contextHome,
				env: this.tmuxEnvironment(),
				deadline,
				cancel,
				limits: TMUX_LIMITS,
			});
			// A pid that has gone makes `ps` exit 1; the rest still holds.
			return new Map(
				answer.stdout
					.toString("utf8")
					.split("\n")
					.flatMap((line) => {
						const match = /^\s*(\d+)\s+(.+)$/u.exec(line);
						return match ? [[Number(match[1]), match[2].trim()] as const] : [];
					}),
			);
		};
		try {
			const groups = await ps(
				"pid=,tpgid=",
				pids.filter((pid) => pid > 0),
			);
			const leaders = await ps("pid=,args=", [
				...new Set([...groups.values()].map(Number)),
			]);
			for (const [pid, group] of groups) {
				const argv = leaders.get(Number(group));
				if (argv !== undefined) found.set(pid, argv);
			}
		} catch {
			// Best effort, as above.
		}
		return found;
	}

	/** The foreground process group of a PTY's terminal, sent `signal`. */
	async ptySignal(
		id: string,
		signal: string,
		cancel = new CancellationToken(),
	): Promise<void> {
		const window = await this.ptyWindow(id, cancel);
		if (window.exited !== undefined)
			throw portFailure("failed", { detail: `PTY ${id}'s program has ended` });
		await this.signalForeground(window.pid, signal, cancel);
	}

	/**
	 * Hold the permit and act on one PTY window this DevHub may act on: its
	 * own, or one from before owners (`anyOwner`: whoever's but another
	 * DevHub's, which is always a conflict).
	 */
	private async ptyOperation<T>(
		id: string,
		cancel: CancellationToken,
		work: (
			run: (args: readonly string[]) => Promise<TmuxOutput>,
			window: PtyWindow,
			socket: SocketName,
		) => Promise<T>,
		options: { readonly anyOwner?: boolean } = {},
	): Promise<T> {
		if (!isPtyWindowId(id)) throw portFailure("failed");
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			await this.ensureVersion(socket, cancel, deadline);
			if ((await this.markerState(socket, cancel, deadline)) !== "owned")
				throw portFailure("conflict");
			const window = (await this.ptyWindows(socket, cancel, deadline)).find(
				(one) => one.id === id,
			);
			if (window === undefined)
				throw portFailure("conflict", { detail: `No PTY ${id} is running` });
			if (
				!options.anyOwner &&
				window.owner !== undefined &&
				window.owner !== this.owner
			)
				throw portFailure("conflict", {
					detail: `PTY ${id} is another DevHub's (${window.owner})`,
				});
			const run = (args: readonly string[]) =>
				this.runTmux(socket, args, this.contextHome, cancel, deadline);
			return await work(run, window, socket);
		} finally {
			release();
		}
	}

	/**
	 * One look at the server, in one client: whose it is (its marker, and
	 * which server), its sessions, every PTY window, and the screens of
	 * `wanted` (`readPtyListing`).
	 */
	private ptyLook(
		socket: SocketName,
		wanted: readonly string[],
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<TmuxOutput> {
		return this.runTmux(
			socket,
			[
				"display-message",
				"-p",
				MARKER_FORMAT,
				";",
				"list-sessions",
				"-F",
				SESSION_FORMAT,
				";",
				"display-message",
				"-p",
				LISTED_FORMAT,
				";",
				"list-panes",
				"-a",
				"-f",
				PTY_MARKED_FILTER,
				"-F",
				PTY_WINDOW_FORMAT,
				";",
				"display-message",
				"-p",
				LISTED_FORMAT,
				...wanted.flatMap((id) => {
					const target = ptyWindowTarget(id);
					return [
						";",
						"display-message",
						"-p",
						"-t",
						target,
						PTY_CAPTURE_FORMAT,
						";",
						"if-shell",
						"-F",
						"-t",
						target,
						PTY_WINDOW_EXISTS_FORMAT,
						`capture-pane -p -J -t ${target}`,
						";",
						"display-message",
						"-p",
						CAPTURE_END_FORMAT,
					];
				}),
			],
			this.contextHome,
			cancel,
			deadline,
		);
	}

	/** Every window of `devhub-pty`, whoever's. */
	private async ptyWindows(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<PtyWindow[]> {
		const output = await this.runTmux(
			socket,
			[
				"display-message",
				"-p",
				SESSION_COUNT_FORMAT,
				";",
				"list-panes",
				"-a",
				"-f",
				PTY_MARKED_FILTER,
				"-F",
				PTY_WINDOW_FORMAT,
			],
			this.contextHome,
			cancel,
			deadline,
		);
		if (!output.success) {
			if (output.noServer || emptyServerRefused(output, 0)) return [];
			throw output.refusal();
		}
		return ptyWindowsFrom(splitRecords(output.stdout).slice(1));
	}

	private async ptySessionThere(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<boolean> {
		const sessions = await this.listSessions(socket, cancel, deadline);
		return sessions.some((session) => session.name === PTY_SESSION);
	}

	/** After a spawn that failed: whether its window, and so its script, is there. */
	private async ptyTaken(
		socket: SocketName,
		id: string,
		cancel: CancellationToken,
	): Promise<boolean | undefined> {
		try {
			const windows = await this.ptyWindows(
				socket,
				cancel,
				OperationDeadline.in(this.timeoutMs),
			);
			return windows.some((window) => window.id === id);
		} catch (failure: unknown) {
			// A start in flight as the shutdown lets go of the runtimes fails on
			// that, and so does this look after it (`shell/lifecycle.ts`): it is
			// the quit's, as `refuse` says a terminal request's. Before that, or
			// after a shutdown past its deadline, not knowing is a failure.
			const said = `after a failed start, DevHub could not read whether PTY ${id} is there${this.where}: ${failureText(failure)}`;
			if (runtimesLetGo()) console.log(`[devhub] quit: ${said}`);
			else console.error(`[devhub] ${said}`);
			return undefined;
		}
	}

	private async checkPtyRoot(root: string): Promise<void> {
		if ((await this.host.stat(root)) !== "directory")
			throw portFailure("root_missing");
		let canonical: string;
		try {
			canonical = await this.host.realpath(root);
		} catch (failure: unknown) {
			throw portFailure("root_inaccessible", { cause: failure });
		}
		if (canonical !== root)
			throw portFailure("conflict", {
				detail: `A PTY was asked for at ${root}, which resolves to ${canonical}: its folder must be its canonical path`,
			});
	}

	/**
	 * A PTY's variables: where it is (`DEVHUB_ORIGIN`: an Agent's, or its
	 * Workspace's for a terminal pane). Which pane a `devhub` runs in is not
	 * one of them: it is the PTY whose terminal is its controlling one.
	 */
	private ptyEnvironment(spec: PtyWindowSpec): Record<string, string> {
		const terminal = spec.kind === "terminal";
		return {
			...this.sessionEnvironment({
				name: PTY_SESSION,
				root: spec.root,
				context: terminal ? WORKSPACE_CONTEXT : AGENT_CONTEXT,
				workspaceId: spec.workspaceId,
				agentId: terminal ? NO_AGENT : spec.id,
			}),
		};
	}

	/** Every process under `roots`, read before they are ended. */
	private async treeOf(
		roots: readonly number[],
		what: string,
		cancel: CancellationToken,
	): Promise<readonly TreeProcess[]> {
		const answer = await this.host.exec({
			argv: ["/bin/sh", "-c", TREE_SCRIPT, "devhub-tree", ...roots.map(String)],
			cwd: this.contextHome,
			env: this.tmuxEnvironment(),
			deadline: OperationDeadline.in(this.timeoutMs),
			cancel,
			limits: TMUX_LIMITS,
		});
		const tree = treeProcesses(answer.stdout.toString("utf8"));
		// A `ps` that could not be read lists nothing, which would read as a
		// tree of nothing: its roots' own processes are there.
		if (answer.code !== 0 || tree.length === 0) {
			throw portFailure("failed", {
				detail: `DevHub could not read which processes ${what} started: ${answer.stderr.toString("utf8").trim() || `ps listed none of them (exit ${String(answer.code ?? answer.signal)})`}`,
			});
		}
		return tree;
	}

	/**
	 * Every DevHub-marked session on this machine's effective socket.
	 *
	 * The socket-taking `inspectOwnedSessions` is for the one caller that has a
	 * socket other than this adapter's — a migration, which is about the socket
	 * being left. Everything else means *this* machine's server, and having to
	 * name the socket to ask about it is a second place the effective name
	 * could be got wrong.
	 */
	/**
	 * Every marked session on this machine's effective socket, with the
	 * DevHub that made it (`OWNER_OPTION`): what the sweep decides on.
	 */
	async markedSessions(
		cancel = new CancellationToken(),
	): Promise<readonly MarkedSession[]> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			await this.ensureVersion(socket, cancel, deadline);
			const { marker, sessions } = await this.inventory(
				socket,
				cancel,
				deadline,
			);
			if (marker === "absent") return [];
			if (marker === "wrong") throw portFailure("conflict");
			const windows = await this.ptyWindows(socket, cancel, deadline);
			return [
				...sessions
					.filter((session) => isMarked(session, this.contextHome))
					.map((session) => ({
						record: this.ownedSessionRecord(session),
						owner: session.owner,
					})),
				// Each PTY is accounted for as a window: whose it is, and
				// whether this DevHub's model names it, is the window's.
				// A Workspace terminal's pane is its session's, which is
				// accounted for above.
				...windows.flatMap((window) =>
					window.kind === "terminal"
						? []
						: [
								{
									record: {
										kind: "pty" as const,
										ptyId: window.id,
										ptyKind: window.kind,
										workspaceId: window.workspaceId,
										sessionName: PTY_SESSION,
									},
									owner: window.owner,
								},
							],
				),
			];
		} finally {
			release();
		}
	}

	/**
	 * Kill one marked session on this machine's effective socket, which must
	 * be this DevHub's (`OWNER_OPTION`) when it is killed: one that is not —
	 * another DevHub's, or one from before owners that this DevHub has not
	 * adopted — is a conflict and stays.
	 */
	async closeMarkedSession(
		record: OwnedSessionRecord,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (record.kind === "pty-session") throw portFailure("conflict");
		if (record.kind === "pty") {
			// The sweep's rule, read on the window itself: only this DevHub's.
			const window = (await this.ptyWindowsAll(cancel)).find(
				(one) => one.id === record.ptyId,
			);
			if (window === undefined) return;
			if (window.owner !== this.owner)
				throw portFailure("conflict", {
					detail: `PTY ${record.ptyId} is ${window.owner === undefined ? "no DevHub's own yet" : `another DevHub's (${window.owner})`}, so this DevHub does not end it`,
				});
			await this.ptyKill(record.ptyId, cancel);
			return;
		}
		const release = await this.gate.acquireOperation(cancel);
		try {
			await this.closeOwnedSessionSync(
				this.socket(),
				record,
				cancel,
				false,
				this.owner,
			);
		} finally {
			release();
		}
	}

	/**
	 * Make a marked session from before owners this DevHub's: written only
	 * on the exact session, and only when it has no owner yet.
	 */
	async adoptMarkedSession(
		record: OwnedSessionRecord,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (record.kind === "pty-session") return;
		if (record.kind === "pty") {
			await this.ptyAdoptWindow(record.ptyId, cancel);
			return;
		}
		// An Agent's session made this DevHub's is moved into `devhub-pty`
		// by the next listing (`ptyList`), as every session of its own is.
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			await this.ensureVersion(socket, cancel, deadline);
			if ((await this.markerState(socket, cancel, deadline)) !== "owned")
				throw portFailure("conflict");
			const current = await this.findOwned(socket, record, cancel, deadline);
			if (!current) return;
			if (current.owner === this.owner) return;
			if (current.owner !== undefined)
				throw portFailure("conflict", {
					detail: `tmux session ${record.sessionName} is another DevHub's (${current.owner})`,
				});
			const output = await this.runTmux(
				socket,
				["set-option", "-t", record.sessionName, OWNER_OPTION, this.owner],
				current.root ?? this.contextHome,
				cancel,
				deadline,
			);
			if (!output.success) throw output.refusal();
		} finally {
			release();
		}
	}

	/**
	 * The exact marked sessions on a socket.
	 *
	 * This is the only operation that turns provider metadata into durable
	 * cleanup records. Unmarked sessions stay an opaque count and never become
	 * kill targets.
	 */
	private async inspectOwnedSessionsSync(
		socket: SocketName,
		cancel: CancellationToken,
	): Promise<TerminalOwnedSessions> {
		const deadline = OperationDeadline.in(this.timeoutMs);
		await this.ensureVersion(socket, cancel, deadline);
		const { marker, sessions } = await this.inventory(socket, cancel, deadline);
		if (marker === "absent") return terminalOwnedSessions([], 0);
		if (marker === "wrong") throw portFailure("conflict");
		const owned: OwnedSessionRecord[] = [];
		for (const session of sessions) {
			if (!isMarked(session, this.contextHome)) continue;
			owned.push(this.ownedSessionRecord(session));
		}
		return terminalOwnedSessions(
			owned,
			Math.max(0, sessions.length - owned.length),
		);
	}

	private ownedSessionRecord(session: SessionInfo): OwnedSessionRecord {
		if (session.context === PTY_CONTEXT && session.name === PTY_SESSION) {
			return { kind: "pty-session", sessionName: PTY_SESSION };
		}
		if (
			session.context === GLOBAL_CONTEXT &&
			session.workspaceId === GLOBAL_ID &&
			session.name === SCRATCH_SESSION
		) {
			return { kind: "scratch", sessionName: SCRATCH_SESSION };
		}
		if (
			session.context === WORKSPACE_CONTEXT &&
			session.workspaceId !== undefined &&
			isUuid(session.workspaceId)
		) {
			return {
				kind: "workspace",
				workspaceId: session.workspaceId,
				sessionName: session.name,
			};
		}
		if (
			session.context === AGENT_CONTEXT &&
			session.agentId !== undefined &&
			session.workspaceId !== undefined &&
			isUuid(session.agentId) &&
			isUuid(session.workspaceId)
		) {
			return {
				kind: "agent",
				agentId: session.agentId,
				workspaceId: session.workspaceId,
				sessionName: session.name,
			};
		}
		const terminalId = terminalIdOfSession(session.name);
		if (
			session.context === TERMINAL_CONTEXT &&
			session.workspaceId !== undefined &&
			isUuid(session.workspaceId) &&
			terminalId !== undefined
		) {
			return {
				kind: "terminal",
				terminalId,
				workspaceId: session.workspaceId,
				sessionName: session.name,
			};
		}
		throw portFailure("conflict");
	}

	private async closeOwnedSessionSync(
		socket: SocketName,
		expected: OwnedSessionRecord,
		cancel: CancellationToken,
		/** Stop what its processes started too (as `ptyKill` does). */
		withTree = false,
		/** Kill it only when this DevHub made it (the sweep's rule). */
		owner?: string,
	): Promise<void> {
		const deadline = OperationDeadline.in(this.timeoutMs);
		await this.ensureVersion(socket, cancel, deadline);
		const marker = await this.markerState(socket, cancel, deadline);
		if (marker === "absent") return;
		if (marker === "wrong") throw portFailure("conflict");

		const candidate = await this.findOwned(socket, expected, cancel, deadline);
		if (!candidate) return;
		// The first marker/list pair only establishes an idempotent candidate.
		// Re-inspect both immediately before the kill, so a replaced session or
		// a changed server marker cannot turn this exact record into a broad,
		// name-based destructive operation.
		const recheck = await this.markerState(socket, cancel, deadline);
		if (recheck === "absent") return;
		if (recheck === "wrong") throw portFailure("conflict");
		const current = await this.findOwned(socket, expected, cancel, deadline);
		if (!current) return;
		if (owner !== undefined && current.owner !== owner)
			throw portFailure("conflict", {
				detail: `tmux session ${expected.sessionName} is ${current.owner === undefined ? "no DevHub's own yet" : `another DevHub's (${current.owner})`}, so this DevHub does not close it`,
			});

		const root = current.root ?? this.contextHome;
		// Read before the kill: once its processes are gone, what they
		// started belongs to init and nothing names it as theirs.
		const tree = withTree
			? await this.sessionTree(socket, expected.sessionName, cancel, deadline)
			: [];
		const output = await this.runTmux(
			socket,
			["kill-session", "-t", expected.sessionName],
			root,
			cancel,
			deadline,
		);
		if (!output.success) throw output.refusal();
		await this.reapTree(tree, cancel);
		// Confirm the destructive operation's result: completion stays
		// idempotent across a crash, and a replacement is never mistaken for
		// the session that was meant to be removed.
		const remaining = await this.listSessions(socket, cancel, deadline);
		const survivor = remaining.find(
			(session) => session.name === expected.sessionName,
		);
		if (!survivor) return;
		throw portFailure(
			this.matchesOwnedRecord(survivor, expected) ? "failed" : "conflict",
		);
	}

	/**
	 * The exact session for a record, or nothing when it is already gone.
	 *
	 * A same-named session that is not the record is a conflict: it must stay
	 * intact.
	 */
	private async findOwned(
		socket: SocketName,
		expected: OwnedSessionRecord,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<SessionInfo | undefined> {
		const sessions = await this.listSessions(socket, cancel, deadline);
		const exact = sessions.find(
			(session) =>
				session.name === expected.sessionName &&
				this.matchesOwnedRecord(session, expected),
		);
		if (exact) return exact;
		if (sessions.some((session) => session.name === expected.sessionName)) {
			throw portFailure("conflict");
		}
		return undefined;
	}

	private matchesOwnedRecord(
		session: SessionInfo,
		expected: OwnedSessionRecord,
	): boolean {
		if (session.name !== expected.sessionName) return false;
		// The anchor an older build's bootstrap made: Scratch's identity.
		if (expected.kind === "scratch") {
			return (
				session.context === GLOBAL_CONTEXT &&
				session.workspaceId === GLOBAL_ID &&
				session.agentId === NO_AGENT &&
				session.root === this.contextHome
			);
		}
		const root = session.root;
		if (root === undefined || !isRootMetadata(root)) return false;
		if (expected.kind === "agent") {
			return (
				session.context === AGENT_CONTEXT &&
				session.workspaceId === expected.workspaceId &&
				session.agentId === expected.agentId &&
				expected.sessionName === agentSessionName(expected.agentId)
			);
		}
		if (expected.kind === "terminal") {
			return (
				session.context === TERMINAL_CONTEXT &&
				session.workspaceId === expected.workspaceId &&
				session.agentId === NO_AGENT &&
				expected.sessionName === terminalSessionName(expected.terminalId)
			);
		}
		// The PTY session is closed whole only by a socket change, which ends
		// every DevHub session on the socket it leaves (the sweep refuses it,
		// `closeMarkedSession`). A PTY is a window, never a session of its own.
		if (expected.kind === "pty-session")
			return session.context === PTY_CONTEXT && session.name === PTY_SESSION;
		if (expected.kind === "pty") return false;
		return (
			session.context === WORKSPACE_CONTEXT &&
			session.workspaceId === expected.workspaceId &&
			session.agentId === NO_AGENT &&
			isWorkspaceSessionName(expected.sessionName, root)
		);
	}

	/** Every process of a session's panes and everything descended from them (`TREE_SCRIPT`). */
	private async sessionTree(
		socket: SocketName,
		sessionName: string,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<readonly TreeProcess[]> {
		const panes = await this.runTmux(
			socket,
			["list-panes", "-s", "-t", sessionName, "-F", "#{pane_pid}"],
			this.contextHome,
			cancel,
			deadline,
		);
		if (!panes.success) throw panes.refusal();
		const roots = panes.stdout
			.toString("utf8")
			.split("\n")
			.filter((line) => /^\d+$/u.test(line))
			.map(Number);
		if (roots.length === 0) return [];
		return await this.treeOf(roots, sessionName, cancel);
	}

	/**
	 * Stop what is still running of `tree` — each process by its pid and its
	 * start, so never one given a pid of it since (`REAP_SCRIPT`) — with a deadline of
	 * its own: the grace before SIGKILL is longer than a tmux command's. What
	 * survives is a failure that names it, never let go.
	 */
	private async reapTree(
		tree: readonly TreeProcess[],
		cancel: CancellationToken,
	): Promise<void> {
		if (tree.length === 0) return;
		const answer = await this.host.exec({
			argv: ["/bin/sh", "-c", REAP_SCRIPT, "devhub-reap", treeLines(tree)],
			cwd: this.contextHome,
			env: this.tmuxEnvironment(),
			deadline: OperationDeadline.in(REAP_GRACE_TENTHS * 100 + 5_000),
			cancel,
			limits: TMUX_LIMITS,
		});
		if (answer.code === 0) return;
		throw portFailure("failed", {
			detail: `The Agent's session was closed, but not everything it started could be stopped: ${answer.stderr.toString("utf8").trim() || `exit ${String(answer.code ?? answer.signal)}`}`,
		});
	}

	/**
	 * Bring the socket up, and do it once at a time.
	 *
	 * Attaching takes a *shared* permit, because two surfaces attaching at once
	 * is normal. Bringing a socket up is not shareable: the second caller sees
	 * a server that exists with its marker not yet written and reads that as
	 * somebody else's tmux — which is how a workspace terminal failed on the
	 * first launch after the socket was empty, while the scratch one succeeded.
	 *
	 * Concurrent callers therefore share one attempt. The result is not cached:
	 * a server can be killed underneath the app between two operations, so the
	 * next operation still verifies for itself.
	 */
	private async ensureServer(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<Inventory> {
		const inFlight = this.serverBootstraps.get(socket);
		if (inFlight) {
			await inFlight;
			// Its listing was read for another caller, which may since have
			// made a session: this one reads its own.
			return this.inventory(socket, cancel, deadline);
		}
		const attempt = this.bringServerUp(socket, cancel, deadline).finally(() => {
			this.serverBootstraps.delete(socket);
		});
		this.serverBootstraps.set(socket, attempt);
		return attempt;
	}

	/**
	 * The server up and DevHub's, answering what it read of the server —
	 * marker, pid and session list in one client (`inventory`) — as of after
	 * the last thing it did.
	 */
	private async bringServerUp(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<Inventory> {
		let server = await this.inventory(socket, cancel, deadline);
		if (server.marker === "wrong") throw portFailure("conflict");
		// A server this DevHub starts is started with its environment
		// (`bootstrapAbsentServer`).
		let started = false;
		if (server.marker === "absent") {
			await this.bootstrapAbsentServer(socket, cancel, deadline);
			server = await this.inventory(socket, cancel, deadline);
			if (server.marker !== "owned") throw portFailure("conflict");
			started = true;
		}
		// A server started by an earlier DevHub was started with that DevHub's
		// environment and theme; this one's are stated before any pane it
		// goes on to make — once per server, which keeps them for its life.
		const pid = server.serverPid ?? "";
		if (pid === "" || this.environmentStatedTo.get(socket) !== pid) {
			if (!started || pid === "")
				await this.stateServerEnvironment(socket, cancel, deadline);
			if (pid !== "") this.environmentStatedTo.set(socket, pid);
		}
		return server;
	}

	async markerState(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<MarkerState> {
		const output = await this.runTmux(
			socket,
			["show-options", "-gqv", PROTOCOL_OPTION],
			this.contextHome,
			cancel,
			deadline,
		);
		if (!output.success) {
			if (output.noServer) return "absent";
			// A reachable server without this option is an existing foreign
			// server, not an absent one. A missing marker is the same
			// fail-closed conflict as an explicitly wrong marker.
			return "wrong";
		}
		if (output.stdout.byteLength === 0) return "wrong";
		return parseOptionValue(output.stdout) === PROTOCOL_VALUE
			? "owned"
			: "wrong";
	}

	/**
	 * Refuse a running server that is not the tmux this runtime runs.
	 *
	 * The executable is DevHub's own (`bundledTmux.ts`, or the one delivered to
	 * a host), so the client needs no `-V`. The server may not be: one an
	 * older DevHub started with the tmux on the PATH (Homebrew's, Ubuntu's 3.4)
	 * outlives it, and a tmux server keeps its own version whatever client
	 * talks to it — format expansion, control mode and the rest are the
	 * server's, so a 3.7c client of a 3.4 server still gets 3.4's escaped
	 * separators and blank control-mode panes. Such a server is refused with a
	 * sentence naming both versions and what to do, and is never stopped by
	 * DevHub: its sessions may be running Agents, which are the person's to end.
	 *
	 * No server is not a mismatch (DevHub starts its own), and a server that
	 * will not answer is left to the marker probe that follows, which reads it
	 * as somebody else's.
	 */
	async ensureVersion(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<void> {
		const expected = this.serverVersion;
		if (expected === undefined || this.acceptedServerOn === socket) return;
		const output = await this.runTmux(
			socket,
			["display-message", "-p", "#{version}"],
			this.contextHome,
			cancel,
			deadline,
		);
		if (!output.success) return;
		const running = parseLines(output.stdout)[0] ?? "";
		if (tmuxRelease(running) !== tmuxRelease(expected)) {
			throw portFailure("incompatible", {
				detail: serverVersionMismatch(
					socket,
					running,
					expected,
					this.where,
					this.tmuxPath(),
				),
			});
		}
		this.acceptedServerOn = socket;
	}

	/**
	 * What every pane of a session DevHub creates is given, beyond the server's.
	 *
	 * One place, because a pane's environment is the one thing about a terminal
	 * that is DevHub's to set, and two places setting it would be two answers
	 * about what a pane knows.
	 */
	private sessionEnvironment(spec: SessionSpec): Record<string, string> {
		return {
			[DEVHUB_ORIGIN]: originValue(
				this.machine,
				spec.context,
				spec.workspaceId,
				spec.agentId,
			),
			...this.paneToolsEnvironment(),
		};
	}

	/**
	 * Once the pane tools are written: where they are, and zsh pointed at
	 * the file that keeps them first on the PATH (`paneToolsZshenv`), with
	 * the `ZDOTDIR` it is to give back.
	 */
	private paneToolsEnvironment(): Record<string, string> {
		const shim = this.paneTools;
		if (!this.paneToolsReady || shim === undefined) return {};
		const userZdotdir = this.context.environment["ZDOTDIR"];
		return {
			[PANE_TOOLS_VARIABLE]: shim.directory,
			ZDOTDIR: join(shim.directory, PANE_TOOLS_ZSH_DIRECTORY),
			...(userZdotdir === undefined
				? {}
				: { [USER_ZDOTDIR_VARIABLE]: userZdotdir }),
		};
	}

	/**
	 * The PATH a pane DevHub creates gets: the pane tools (the clipboard
	 * tools) in front on every machine (`ensurePaneTools`), kept first by
	 * zsh's hook (`paneToolsZshenv`), and on a host DevHub's own `devhub`
	 * after them.
	 *
	 * No `devhub` on the machine DevHub runs on: here `devhub` is whatever the
	 * person installed on their own PATH, and putting a second one ahead of it
	 * would be DevHub overruling a choice they made. On a host nothing on the
	 * PATH can reach DevHub at all, so this is the difference between having
	 * the command and not having it.
	 *
	 * `undefined` too when the machine has no PATH of its own: a pane that can
	 * run `devhub` and not `ls` is worse than a pane with no `devhub`, and it
	 * would be DevHub that broke it.
	 *
	 * **Where this is applied is the whole of defect (C).** It used to be a
	 * `new-session -e PATH=…` entry, on the belief — written down in
	 * `docs/remote-ssh.md` — that a pane inherits the tmux server's environment
	 * plus the session's explicit entries. For PATH that is false, and tmux
	 * means it to be: a new pane's PATH comes from **the client that created
	 * the session**, and it beats both the server's environment and the
	 * session's own `-e`. Measured against tmux 3.7c, the version DevHub ships:
	 * a server started with `/serverpath`, a session created with
	 * `-e PATH=/epath` by a client holding `/clientpath`, gives
	 * `show-environment -t` of `/epath` and a pane of `/clientpath`. On the
	 * host that read as `DEVHUB_ORIGIN` arriving, the session environment
	 * naming the tagged directory, and `command -v devhub` in the pane being
	 * empty.
	 *
	 * So it is stated on the client, which DevHub runs and therefore controls —
	 * every tmux client DevHub starts, the exec'd ones and the attaching PTY
	 * alike, through the one `tmuxEnvironment`. One rule for both machines: on
	 * this one there is nothing to put in front, so nothing is.
	 */
	private panePath(base: string | undefined): string | undefined {
		const directories = [
			this.paneToolsReady ? this.paneTools?.directory : undefined,
			this.paneBinDirectory,
		].filter((directory) => directory !== undefined);
		if (directories.length === 0) return undefined;
		if (base === undefined || base.length === 0) return undefined;
		return `${directories.join(":")}:${base}`;
	}

	/**
	 * Write the pane tools on this machine, if they are not written yet: the
	 * clipboard tools and zsh's `.zshenv`; whether they are there. From then
	 * on the directory is in front of every pane's PATH (`panePath`). The
	 * `tmux` and `nvim` an older DevHub put in this directory, with the
	 * latter's two files, are removed: a shell started before still has the
	 * directory on its PATH, and `tmux` and `nvim` there are to be the
	 * person's own (a terminal is not in tmux, `launchScriptText`). A directory DevHub cannot
	 * write is logged and tried again for the next session.
	 */
	async ensurePaneTools(): Promise<boolean> {
		const shim = this.paneTools;
		if (shim === undefined) return false;
		if (this.tmux.kind === "unavailable") return false;
		this.paneToolsWritten ??= (async () => {
			try {
				await this.host.makeDirectory(
					join(shim.directory, PANE_TOOLS_ZSH_DIRECTORY),
				);
				await this.host.writeTextFile(
					join(shim.directory, PANE_TOOLS_ZSH_DIRECTORY, ".zshenv"),
					paneToolsZshenv(),
					0o644,
				);
				await this.writeClipboardShims(shim.directory);
				for (const stale of ["tmux", "nvim", "nvim-shim.json", "nvim-keys.lua"])
					await this.host.removeTree(join(shim.directory, stale));
				this.paneToolsReady = true;
				return true;
			} catch (failure: unknown) {
				console.error(
					`[devhub] DevHub's pane tools could not be written${this.where}: ${failureText(failure)}`,
				);
				this.paneToolsWritten = undefined;
				return false;
			}
		})();
		return this.paneToolsWritten;
	}

	/**
	 * The clipboard tools among the pane tools (`clipboardShims.ts`):
	 * on a host, its `devhub` (`paneBinDirectory`); here, this Mac's `devhub`
	 * binary on the app's control socket. Whether they were written: a
	 * machine without the `devhub` command has none, and its panes keep
	 * whatever tools the machine has.
	 */
	private async writeClipboardShims(directory: string): Promise<boolean> {
		let target: Parameters<typeof clipboardShimScript>[2];
		if (this.paneBinDirectory !== undefined) {
			target = {
				kind: "remote",
				devhub: join(this.paneBinDirectory, "devhub"),
			};
		} else {
			const devhub =
				this.controlSocketPath === undefined
					? undefined
					: await this.host.devhubProgram();
			if (
				devhub === undefined ||
				devhub.kind === "unavailable" ||
				this.controlSocketPath === undefined
			) {
				for (const tool of CLIPBOARD_TOOLS)
					await this.host.removeTree(join(directory, tool));
				return false;
			}
			target = {
				kind: "local",
				devhub: devhub.path,
				controlSocket: this.controlSocketPath,
			};
		}
		for (const tool of CLIPBOARD_TOOLS) {
			await this.host.writeTextFile(
				join(directory, tool),
				clipboardShimScript(tool, directory, target),
				0o755,
			);
		}
		return true;
	}

	/**
	 * A session's command as its pane runs it: `/bin/sh` reading a script on
	 * this machine that is the command (`launchScriptText`).
	 *
	 * The command is never put on tmux's own command line, because that line
	 * is at most `TMUX_COMMAND_LIMIT` bytes and a command is as long as
	 * whatever it carries: an orchestrator's charter was over 55 KB, and its
	 * `new-session` was refused as `command too long`. Every session's
	 * command takes the same way, whatever its kind or size, on whichever
	 * machine it runs. Its environment stays on `-e`: that is the session's,
	 * and short.
	 *
	 * The script removes itself as it starts. DevHub removes it only when it
	 * knows the pane never will (`settleLaunch`), and a crash's leftovers are
	 * swept before the first launch (`sweepLaunchScripts`).
	 */
	private async launchScript(
		command: AgentSessionCommand | undefined,
	): Promise<{
		readonly file: OneShotFile;
		readonly argv: readonly string[];
	}> {
		for (const argument of command === undefined
			? []
			: [command.file, ...command.args]) {
			const bytes = Buffer.byteLength(argument, "utf8");
			if (bytes > EXEC_ARGUMENT_LIMIT) {
				throw portFailure("failed", {
					detail: `An argument of the command would be ${bytes} bytes, over the ${EXEC_ARGUMENT_LIMIT} bytes one argument can be, so DevHub did not start it`,
				});
			}
		}
		this.launchScriptsSwept ??= this.sweepLaunchScripts();
		await this.launchScriptsSwept;
		const file = await OneShotFile.create(
			this.host,
			this.scratchDirectory,
			`${LAUNCH_SCRIPT_PREFIX}-${this.launchTag}`,
			launchScriptText(command),
		);
		return { file, argv: ["/bin/sh", file.path] };
	}

	/**
	 * Remove this DevHub's launch scripts a crash left behind: written, and
	 * then DevHub or tmux gone before a pane read one. Only its own
	 * (`launchTag`), and only those over a minute old — a launch takes
	 * milliseconds, and another DevHub with the same tag on another Mac may be
	 * launching on this machine right now. A sweep that could not run is
	 * reported, and the launch goes on.
	 */
	private async sweepLaunchScripts(): Promise<void> {
		try {
			const answer = await this.host.exec({
				argv: [
					"find",
					this.scratchDirectory,
					"-maxdepth",
					"1",
					"-type",
					"f",
					"-name",
					`${LAUNCH_SCRIPT_PREFIX}-${this.launchTag}-*`,
					"-mmin",
					"+1",
					"-exec",
					"rm",
					"-f",
					"{}",
					"+",
				],
				cwd: this.contextHome,
				env: this.tmuxEnvironment(),
				deadline: OperationDeadline.in(this.timeoutMs),
				cancel: new CancellationToken(),
				limits: TMUX_LIMITS,
			});
			if (answer.code !== 0) {
				throw new Error(
					answer.stderr.toString("utf8").trim() ||
						`find exited ${String(answer.code ?? answer.signal)}`,
				);
			}
		} catch (failure: unknown) {
			this.reportAnomaly(
				failure,
				`Removing the launch scripts a crash left in ${this.scratchDirectory}${this.where}`,
			);
		}
	}

	/** Remove a file DevHub wrote, reporting a removal that did not happen. */
	private async discard(file: OneShotFile): Promise<void> {
		try {
			await file.remove();
		} catch (failure: unknown) {
			this.reportAnomaly(failure, `Removing ${file.path}${this.where}`);
		}
	}

	/**
	 * After a launch that failed: remove its script only when the pane is
	 * known not to have it (`taken` false). A pane that may have it removes
	 * it itself as it starts, and removing it first would stop that pane's
	 * command from starting; not knowing is left the same way, for the sweep.
	 */
	private async settleLaunch(
		launch: { readonly file: OneShotFile } | undefined,
		taken: boolean | undefined,
	): Promise<void> {
		if (launch !== undefined && taken === false)
			await this.discard(launch.file);
	}

	/** Answers the session list, read back in the same client as the create. */
	/**
	 * Every session on the socket, with its whole marker tuple, in one command.
	 *
	 * The markers are read by `-F` rather than by a `show-options` per field.
	 * That is not only cheaper — it is the difference between an inventory that
	 * costs one process and one that costs `4N + 1`, which on a cold start with
	 * a dozen sessions is what made a single attach spawn dozens of tmuxes —
	 * but also atomic per session: the five values come out of one expansion of
	 * one session, so a tuple can no longer be assembled from a session that
	 * was replaced between two reads of it.
	 *
	 * The four markers are only ever set on a session, never globally, so the
	 * format expands exactly what `show-options -t <session> -qv` answered. An
	 * unset marker expands to the empty string, and DevHub never writes an
	 * empty marker: empty therefore means absent, as it did before.
	 */
	async listSessions(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<SessionInfo[]> {
		activityCounters.record(COUNTER.tmuxListSessions);
		const output = await this.runTmux(
			socket,
			["list-sessions", "-F", SESSION_FORMAT],
			this.contextHome,
			cancel,
			deadline,
		);
		if (!output.success) {
			if (output.noServer) return [];
			throw output.refusal();
		}
		const sessions = sessionsFrom(
			parseRecords(output.stdout, SESSION_FIELDS.length),
		);
		this.listedSessions.set(
			socket,
			sessions.map((session) => session.name),
		);
		return sessions;
	}

	/**
	 * Every attached client on the socket, which is every terminal on screen.
	 *
	 * A client is a terminal somebody is looking at, so this number is the one
	 * fact that says whether clients are leaking: it must never exceed the
	 * terminals that are open. A client that outlived its terminal is invisible
	 * everywhere else — it holds no window of its own, and the session it
	 * attached to looks exactly the same with it there — so counting them is
	 * how the leak becomes something a person can see (`devhub --metrics`).
	 *
	 * No server means no clients, in the same shape `listSessions` gives no
	 * sessions: an app that has not started a terminal yet is not a failure.
	 */
	async listClients(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<ClientInfo[]> {
		const output = await this.runTmux(
			socket,
			["list-clients", "-F", CLIENT_FORMAT],
			this.contextHome,
			cancel,
			deadline,
		);
		if (!output.success) {
			if (output.noServer) return [];
			throw output.refusal();
		}
		return parseRecords(output.stdout, CLIENT_FIELDS.length).map((record) => ({
			tty: record[1] ?? "",
			session: record[2] ?? "",
		}));
	}

	/** The client list on the effective socket, for whoever is asking. */
	async listClientsUnlocked(
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<ClientInfo[]> {
		return this.listClients(this.socket(), cancel, deadline);
	}

	/**
	 * The server's marker and its whole session list, in one tmux client.
	 *
	 * Every caller that decides anything asks both questions — "is this
	 * server DevHub's" and "what is on it" — and asking them as two clients
	 * cost two forks and two execs for one answer. On the Agent reconciler,
	 * which runs five times a second, that was the whole of what an idle
	 * DevHub spent once the screen captures were gone.
	 *
	 * The marker is read *first* in the client's queue, so the answer is still
	 * ordered the way the two separate commands were: a foreign server is
	 * refused before its listing is read, not after. tmux ends a client's queue
	 * at the first command that fails, so a failure with nothing on stdout is
	 * the marker probe's own — there is no server — and a failure with the
	 * marker record on stdout is the listing's.
	 */
	async inventory(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<Inventory> {
		activityCounters.record(COUNTER.tmuxListSessions);
		const output = await this.runTmux(
			socket,
			[
				"display-message",
				"-p",
				MARKER_FORMAT,
				";",
				"list-sessions",
				"-F",
				SESSION_FORMAT,
			],
			this.contextHome,
			cancel,
			deadline,
		);
		if (!output.success && output.stdout.byteLength === 0) {
			// The marker probe itself did not answer. An absent server says so
			// on stderr; anything else is a reachable server this command could
			// not read, which is the same fail-closed conflict as a wrong
			// marker. A socket that could not be used at all never gets here —
			// `runTmuxSpec` throws what `serverReach` says about it — because
			// no server was reached to be anybody's.
			return {
				marker: output.noServer ? "absent" : "wrong",
				sessions: [],
			};
		}
		const records = parseRecords(output.stdout, SESSION_FIELDS.length);
		const first = records[0];
		if (first === undefined || first[0] !== MARKER_RECORD) {
			throw shapeFailure("no marker where the marker record should be");
		}
		const marker: MarkerState = first[1] === PROTOCOL_VALUE ? "owned" : "wrong";
		if (marker !== "owned") return { marker, sessions: [] };
		const server = { serverPid: first[2] ?? "" };
		if (!output.success) {
			// The server was DevHub's and went away between the two commands,
			// which is the same answer an absent server gives: nothing is on it.
			if (output.noServer) return { marker, sessions: [], ...server };
			throw output.refusal();
		}
		return { marker, sessions: sessionsFrom(records.slice(1)), ...server };
	}

	/** The configured shell's name on this machine, when DevHub knows it. */
	get configuredShell(): string | undefined {
		return this.shellName;
	}

	/**
	 * Probe or bootstrap an absent server through a startup config.
	 *
	 * tmux reads `-f` only while creating a new server; against an existing one
	 * this invocation is a read-only `show-options` probe and the config is
	 * ignored. That closes the absent-to-wrong-marker race without ever issuing
	 * a mutating command to a server DevHub does not own.
	 */
	private async bootstrapAbsentServer(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<void> {
		const bootstrap = await OneShotFile.create(
			this.host,
			this.scratchDirectory,
			"devhub-tmux-bootstrap",
			serverConfig(),
		);
		let output: TmuxOutput;
		try {
			// `show-options` alone does not create a server. Start it and read
			// the marker in one client queue: on an existing server
			// `start-server` is a no-op and the startup config is ignored, so
			// this stays observational; on a new server the config has set the
			// marker before the read.
			const command = [
				"start-server",
				";",
				"show-options",
				"-gqv",
				PROTOCOL_OPTION,
			];
			output = await this.runTmuxSpec(
				{
					file: this.executable().path,
					args: [
						...this.tmuxArgs,
						"-f",
						bootstrap.path,
						"-L",
						socket,
						...command,
					],
					cwd: this.contextHome,
					// A new server's global environment is the environment of
					// the client that started it, so the theme is in the very
					// first pane as well.
					env: this.serverEnvironment(),
				},
				command,
				cancel,
				deadline,
			);
		} finally {
			await this.discard(bootstrap);
		}
		if (!output.success) throw output.refusal();
		if (output.stdout.byteLength === 0) throw portFailure("conflict");
		if (parseOptionValue(output.stdout) !== PROTOCOL_VALUE) {
			throw portFailure("conflict");
		}
	}

	/**
	 * What a DevHub server's global environment is: the client's
	 * (`tmuxEnvironment`) with the theme over it. A server DevHub starts is
	 * started with it, and one an earlier DevHub started is told it
	 * (`stateServerEnvironment`).
	 */
	private serverEnvironment(): Record<string, string> {
		return {
			...definedEnvironment(this.tmuxEnvironment()),
			...this.themeEnvironment(),
		};
	}

	/**
	 * The client's environment: this machine's, and what a pane here must get.
	 *
	 * Two things are true of every tmux client DevHub starts, so both are said
	 * here and nowhere else.
	 *
	 * A DevHub launched from inside a tmux pane must still create and inspect
	 * its own dedicated server rather than inheriting the parent client's
	 * nested-session hints, so `TMUX` and `TMUX_PANE` go.
	 *
	 * And the PATH a pane DevHub creates will have is the *client's* PATH —
	 * tmux takes it from the client that created the session, over the server's
	 * environment and over `new-session -e` alike — so the pane's PATH is
	 * stated here, on the client, and not as a session variable that a pane
	 * will never read. See `panePath`.
	 */
	private tmuxEnvironment(): Record<string, string | undefined> {
		const env = { ...this.context.environment, ...this.tmuxOwnEnvironment };
		delete env.TMUX;
		delete env.TMUX_PANE;
		const pane = this.panePath(env["PATH"]);
		if (pane !== undefined) env["PATH"] = pane;
		return env;
	}

	async runTmux(
		socket: SocketName,
		args: readonly string[],
		_cwd: string,
		cancel: CancellationToken,
		deadline: OperationDeadline,
		/** What the client reads (`source-file -`): never argv, which `ps` shows. */
		stdin?: Uint8Array,
	): Promise<TmuxOutput> {
		const ending = tmuxSubcommand(args).startsWith("kill-");
		const before = this.endingOn.get(socket);
		if (ending) {
			this.endingOn.set(socket, {
				underWay: (before?.underWay ?? 0) + 1,
				settled: false,
			});
		}
		const vouched = !ending && before === undefined;
		const afterEveryKill = !ending && before?.settled === true;
		let output: TmuxOutput;
		try {
			output = await this.runTmuxSpec(
				{
					file: this.executable().path,
					args: [...this.tmuxArgs, "-L", socket, ...args],
					// The client's working directory must stay usable even when a
					// workspace has been deleted; session creation still receives its
					// target root through tmux's explicit `-c` argument.
					cwd: this.contextHome,
					env: this.tmuxEnvironment(),
				},
				args,
				cancel,
				deadline,
				stdin,
			);
		} finally {
			const now = this.endingOn.get(socket);
			if (ending && now !== undefined) {
				now.underWay -= 1;
				now.settled = now.underWay === 0;
			}
		}
		const after = this.endingOn.get(socket);
		if (
			!ending &&
			output.success &&
			after !== undefined &&
			after.settled &&
			afterEveryKill
		) {
			// Started after every kill there had ended, and the server answered.
			this.endingOn.delete(socket);
		}
		if (output.serverLost && vouched) this.serverDied(socket, args);
		return output;
	}

	/**
	 * The machine's PTY stream (its one control client, `machineWatch.ts`)
	 * ended because the server went away under it (`serverReach` read its
	 * reason as `server_lost`). Said as the same one event a command that
	 * saw it says, unless DevHub was ending that server itself. True when it
	 * is the server's loss, which its panes go with.
	 */
	streamLost(reason: string): boolean {
		if (serverReach(Buffer.from(reason))?.kind !== "server_lost") return false;
		const socket = this.socket();
		if (this.endingOn.has(socket)) return false;
		this.serverDied(socket, ["attach-session"]);
		return true;
	}

	/**
	 * The server DevHub was using went away under a command, and DevHub was
	 * not ending it: it died, and every terminal and Agent session on it
	 * ended with it. Said, never only survived: the caller goes on as with no
	 * server, and the next thing opened starts a new, empty one, which is
	 * exactly what would otherwise hide the loss.
	 *
	 * Once per server: the sessions listed for it go with it, and the next
	 * server is version-checked as the new server it is.
	 */
	private serverDied(socket: SocketName, args: readonly string[]): void {
		const sessions = this.listedSessions.get(socket);
		this.listedSessions.delete(socket);
		if (this.acceptedServerOn === socket) this.acceptedServerOn = undefined;
		this.reportAnomaly(
			new Error(serverDiedDetail(socket, sessions, tmuxSubcommand(args))),
			`Keeping the terminal server on socket "${socket}"${this.where} running`,
		);
	}

	/**
	 * The one choke point every tmux DevHub runs goes through.
	 *
	 * Both halves of "what went wrong" are known here and only here — the
	 * subcommand, from the argv about to be run, and tmux's own words, from the
	 * stderr that comes back — so both halves of the diagnostic are composed
	 * here: a timeout is named on the way out, a socket tmux could not use is
	 * thrown on the way out (`serverReach`), and a refusal is carried on the
	 * result for whichever caller decides the exit was a failure.
	 *
	 * `command` is what the client sends the server — the argv after the
	 * global options — and one over `TMUX_COMMAND_LIMIT` is refused here, by
	 * size, rather than run for tmux to refuse it as `command too long`.
	 */
	private async runTmuxSpec(
		spec: CommandSpec,
		command: readonly string[],
		cancel: CancellationToken,
		deadline: OperationDeadline,
		stdin?: Uint8Array,
	): Promise<TmuxOutput> {
		const subcommand = tmuxSubcommand(command);
		const bytes = tmuxCommandBytes(command);
		if (bytes > TMUX_COMMAND_LIMIT) {
			throw portFailure("failed", {
				detail: `tmux \`${subcommand}\` would be ${bytes} bytes, over the ${TMUX_COMMAND_LIMIT} bytes a tmux command can carry, so DevHub did not send it`,
			});
		}
		const answer = await this.host
			.exec({
				argv: [spec.file, ...spec.args],
				cwd: spec.cwd,
				env: spec.env,
				...(stdin === undefined ? {} : { stdin }),
				deadline,
				cancel,
				limits: TMUX_LIMITS,
			})
			.catch((error: unknown) => {
				throw tmuxSilence(error, subcommand, deadline);
			});
		const success = answer.code === 0 && answer.signal === null;
		const reach = success ? undefined : serverReach(answer.stderr);
		if (reach?.kind === "socket_unusable") throw reach.failure;
		return {
			...answer,
			success,
			noServer: reach?.kind === "no_server" || reach?.kind === "server_lost",
			serverLost: reach?.kind === "server_lost",
			refusal: () => tmuxRefusal(subcommand, answer.stderr),
		};
	}

	/** The argv that attaches one PTY client to an exact marked session. */
	attachArgv(sessionName: string): readonly string[] {
		return [
			...this.tmuxArgs,
			"-L",
			this.socket(),
			"attach-session",
			"-t",
			sessionName,
		];
	}

	tmuxPath(): string {
		return this.executable().path;
	}

	/**
	 * The environment a tmux client DevHub opens a PTY on runs in, whole.
	 *
	 * The same environment `runTmuxSpec` gives every other tmux client DevHub
	 * runs — this machine's own, plus what the executable needs to be itself —
	 * with the terminal's own `TERM` and `COLORTERM` on it. It used to be only
	 * the executable's own two variables, merged at the ledger over *this Mac's*
	 * environment, which is a Mac `PATH` and a Mac `TMPDIR` handed to a client
	 * on somebody's NAS. One machine's environment is composed in one place, and
	 * this is the same place.
	 */
	tmuxEnv(): Readonly<Record<string, string>> {
		return definedEnvironment(terminalEnvironment(this.tmuxEnvironment()));
	}

	/**
	 * What this tmux needs added to whatever environment it is started in.
	 *
	 * For a client DevHub does **not** start: the workbench's integrated
	 * terminal, which VS Code's pty host spawns from the launcher script. That
	 * client already has the machine's environment — it is a child of the REH
	 * over there — so what it is missing is only what belongs to the executable,
	 * and a tmux DevHub shipped to a host carries its own compiled terminfo
	 * database that nothing else on the machine knows about. Without `TERMINFO`
	 * it refuses with `missing or unsuitable terminal: xterm-256color` and the
	 * tab closes as fast as it opened.
	 *
	 * Empty here, where tmux is the person's own and reads the machine's own
	 * database.
	 */
	tmuxRequires(): Readonly<Record<string, string>> {
		return this.tmuxOwnEnvironment;
	}
}
