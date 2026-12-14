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

import {
	REAP_GRACE_TENTHS,
	REAP_SCRIPT,
	TREE_SCRIPT,
	treePids,
} from "./processTree.js";
import { shellQuote, shellQuoteArgv } from "../runtime/quote.js";
import { activityCounters, COUNTER } from "../diagnostics/counters.js";
import { localRuntime } from "../runtime/registry.js";
import { NO_USER_TMUX_CONFIG } from "../runtime/runtime.js";
import type {
	ExecLimits,
	Runtime,
	RuntimeId,
	UserTmuxConfig,
} from "../runtime/runtime.js";
import { terminalEnvironment, type PtyLaunch, type PtyPlan } from "./pty.js";
import { createHash, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
	CLEAN,
	busy,
	unknownResource,
	type ResourceInspection,
} from "../../model/domain.js";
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
	SCRATCH_TARGET,
	terminalOwnedSessions,
	terminalPreflight,
	type AgentSessionCommand,
	type MarkedSession,
	type OwnedSessionRecord,
	type RequiredTerminalSet,
	type RuntimeLaunchContext,
	type SocketName,
	type TerminalInspection,
	type TerminalOwnedSessions,
	type TerminalPreflight,
	type TerminalTarget,
	type WorkspaceTerminalTarget,
	type PaneTerminalTarget,
} from "./ports.js";
import { requiredTerminalSet, workspaceTarget } from "./ports.js";
import { commandName, KNOWN_SHELLS, type PaneSample } from "./paneActivity.js";
import { failureText } from "../../model/wire.js";
import {
	PANE_TOOLS_VARIABLE,
	PANE_TOOLS_ZSH_DIRECTORY,
	paneTmuxScript,
	paneToolsZshenv,
	USER_ZDOTDIR_VARIABLE,
} from "./paneTools.js";
import { CLIPBOARD_TOOLS, clipboardShimScript } from "./clipboardShims.js";
import { runtimesLetGo } from "../shell/lifecycle.js";
import { PANE_STATE, PANE_STATE_FIELDS } from "../pty/tmux/restore.js";
import { PTY_TARGET, type PtyMouseModes } from "../pty/tmux/input.js";
import {
	PTY_BELL_MESSAGE,
	PTY_DIED_MESSAGE,
	PTY_OPTION,
	PTY_SESSION,
} from "../pty/tmux/names.js";

const PROTOCOL_OPTION = "@devhub-protocol";
const PROTOCOL_VALUE = "1";
/**
 * Which user config the running server has been given, as a digest of it.
 *
 * A tmux server outlives DevHub, and `-f` is read once, while it starts. So a
 * server that came up before the person's `tmux.conf` existed — the ordinary
 * shape of a fresh machine, where the dotfiles land after the first launch —
 * would go on running without it until something killed it, and there is
 * nothing about the server that says so.
 *
 * The digest is that missing fact, kept where the server keeps everything else
 * DevHub knows about it. `applyUserConfig` compares it with the config the
 * machine has now and sources the file when they differ, so the rule is one
 * sentence: **the server DevHub is attached to runs DevHub's current config.**
 */
const CONFIG_DIGEST_OPTION = "@devhub-config-digest";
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
 * An Agent's own terminal, drawn with its Agent (`PaneTerminalTarget`,
 * `model/agentTerminal.ts`). Its own context rather than an Agent's or the
 * Workspace's, because it is neither: the sweep accounts for it by its
 * Agent's terminal, nothing reads its screen as an Agent, and it is never
 * recreated on demand as the Workspace's session is.
 */
const TERMINAL_CONTEXT = "terminal";
const GLOBAL_ID = "global";
/** The marker value a session that is not an Agent carries. */
const NO_AGENT = "none";
export const SCRATCH_SESSION = "scratch";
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
		// Two more server facts ride along, so an attach reads all it decides
		// on in one client: the user config the server last sourced
		// (`applyUserConfig`), and which server this is — a server's pid is
		// what a fact stated to it once (the theme, a session's options) is
		// remembered by.
		`#{${CONFIG_DIGEST_OPTION}}`,
		"#{pid}",
	]
		.concat(Array.from({ length: SESSION_FIELDS.length - 4 }, () => ""))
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
/** Which of the two listings a record of `listWindowsAndPanes` came from. */
const WINDOW_RECORD = "window";
const PANE_RECORD = "pane";
const MAX_SESSIONS = 1024;
const MAX_WINDOWS = 256;
const MAX_PANES = 1024;
const POLL_INTERVAL_MS = 5;
const DEFAULT_TIMEOUT_MS = 3_000;
const BOOTSTRAP_ENV_ROOT = "DEVHUB_BOOTSTRAP_ROOT";
const BOOTSTRAP_ENV_USER_CONFIG = "DEVHUB_USER_TMUX_CONFIG";
/**
 * The prefix a session-environment entry is handed to the bootstrap under.
 *
 * Scratch is created by the config below rather than by `createSession`, and a
 * pane cannot tell which of the two made it — so both have to state the same
 * session environment. Rather than write it twice, the config is generated from
 * the same map: one `-e KEY="$DEVHUB_BOOTSTRAP_E_KEY"` per entry, and the
 * values arrive in the environment the server is started with, which is where
 * tmux expands `$VAR` in a config file from.
 */
const BOOTSTRAP_ENV_PREFIX = "DEVHUB_BOOTSTRAP_E_";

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
 * A terminal pane's id (`r…`, its PTY's), in that pane's environment: the
 * `devhub` run there sends it as the pane it runs in (`self`).
 */
export const DEVHUB_PANE = "DEVHUB_PANE";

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

/** The session environment, as the variables the bootstrap config reads it from. */
function bootstrapEnvironment(
	sessionEnvironment: Readonly<Record<string, string>>,
): Record<string, string> {
	return Object.fromEntries(
		Object.entries(sessionEnvironment).map(([name, value]) => [
			`${BOOTSTRAP_ENV_PREFIX}${name}`,
			value,
		]),
	);
}

/**
 * The startup config an absent server is created with.
 *
 * `-f` selects this file instead of tmux's normal startup config. The user's
 * own config is sourced by a fixed environment variable, so no user value is
 * ever interpolated into argv. The ownership transaction is one tmux command
 * sequence: a failure creating Scratch — because a trusted user config already
 * made a foreign session with that name, say — stops every following metadata
 * and marker command, so a half-owned server cannot exist.
 */
function bootstrapConfig(
	sessionEnvironment: Readonly<Record<string, string>>,
	owner: string,
): string {
	if (!isOwnerId(owner)) throw new Error(`not an owner id: ${owner}`);
	const names = Object.keys(sessionEnvironment).sort();
	return [
		// A copy reaches this Mac's clipboard (`%paste-buffer-changed`,
		// `controlClient.ts`) only from a buffer, and tmux's default,
		// `external`, makes none of a program's OSC 52 — Neovim's
		// `vim.ui.clipboard.osc52`, a TUI's copy, one from inside a container
		// on a host. So DevHub's server starts with `on`, before the person's
		// config, which can still say `external` or `off` (`docs/clipboard.md`).
		// A program's OSC 52 *read* gets tmux's own top buffer
		// (`get-clipboard buffer`), never the Mac's clipboard.
		"set -s set-clipboard on",
		'source-file -q "$DEVHUB_USER_TMUX_CONFIG"',
		// Every client this server will ever have is a control client DevHub
		// draws itself, and its panes' engines render 24-bit colour. Saying so
		// once, on the server,
		// is what makes a pane's programs emit 24-bit sequences instead of asking
		// terminfo and quantising to 256 — the visible symptom being a colour ramp
		// that comes out in bands.
		//
		// `-a` appends to whatever the user's config just set, so a user who
		// declares features for their own outside terminal keeps them; `-s` because
		// `terminal-features` is a server option. The leading comma is the empty
		// first entry of the list tmux parses, which is how a pattern:feature pair
		// is spelled.
		//
		// No `terminal-overrides Tc` fallback: `terminal-features` arrived in tmux
		// 3.2 and every tmux DevHub runs is its own 3.7c (`bundledTmux.ts`), so
		// the older spelling is unreachable and would only be a second way to say
		// the same thing.
		"set -as terminal-features ',*:RGB'",
		// The two variables above are DevHub's, not the user's, and a tmux server
		// hands its whole environment to every shell it ever starts — so left in
		// place they would show up in `env` in every pane, for the life of the
		// server, long after the one command that needed them.
		//
		// Unsetting them here, *before* the session is created, is what keeps that
		// out of the very first pane as well. It costs nothing: tmux expands `$VAR`
		// in a config file from the environment the server was started with, not
		// from the global environment this edits, so the `new-session` below still
		// sees the root.
		[
			`set-environment -gu ${BOOTSTRAP_ENV_ROOT}`,
			`set-environment -gu ${BOOTSTRAP_ENV_USER_CONFIG}`,
			...names.map(
				(name) => `set-environment -gu ${BOOTSTRAP_ENV_PREFIX}${name}`,
			),
		].join(" ; "),
		[
			// Scratch is created here and not by `createSession`, so its session
			// environment has to be stated here too — the same `new-session -e`
			// channel and the same values, from the same map. A Scratch pane
			// without them would be a pane whose `devhub` is missing or falls back
			// to the containing-Workspace rule, for no reason anybody could see.
			`new-session -d -s ${SCRATCH_SESSION} -c "$${BOOTSTRAP_ENV_ROOT}"${names
				.map((name) => ` -e ${name}="$${BOOTSTRAP_ENV_PREFIX}${name}"`)
				.join("")}`,
			`set-option -t ${SCRATCH_SESSION} ${CONTEXT_OPTION} ${GLOBAL_CONTEXT}`,
			`set-option -t ${SCRATCH_SESSION} ${WORKSPACE_ID_OPTION} ${GLOBAL_ID}`,
			`set-option -t ${SCRATCH_SESSION} ${ROOT_OPTION} "$${BOOTSTRAP_ENV_ROOT}"`,
			`set-option -t ${SCRATCH_SESSION} ${AGENT_ID_OPTION} ${NO_AGENT}`,
			`set-option -t ${SCRATCH_SESSION} ${OWNER_OPTION} ${owner}`,
			`set-option -g ${PROTOCOL_OPTION} ${PROTOCOL_VALUE}`,
		].join(" ; "),
		"",
	].join("\n");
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
	/** An owned server's: the config digest it records ("" for none). */
	readonly configDigest?: string;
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

/** The identity a target resolves to on a given server. */
export interface TargetIdentity {
	readonly sessionName: string;
	readonly root: string;
	readonly workspaceId: string;
	readonly context: string;
	/** `none` for everything that is not an Agent. */
	readonly agentId: string;
}

/**
 * The tmux options a session carries because of what it is.
 *
 * **The window follows its client.** `window-size latest` is tmux's own
 * default, and DevHub says it out loud because DevHub is the reason a window
 * might not have it. An earlier build resized the session's window explicitly
 * on every client resize, and an explicit `resize-window` latches that window
 * to `window-size manual` for good. The call is gone, but the latch it left
 * is not: it lives in the tmux server, and the server outlives the app. So a
 * window that was ever resized by that build stayed frozen at the size the
 * last DevHub happened to be — a person closed the app, reopened it larger,
 * and got the old geometry with the shell drawing into part of the pane.
 *
 * That is not a preference of the user's being overridden. It is DevHub
 * clearing a value DevHub itself wrote, which is why it is stated for every
 * session rather than only the ones DevHub owns outright, and why it is
 * re-stated on every open rather than only at creation.
 *
 * **An Agent has no status bar.** An Agent session is not a tmux the user
 * drives. Nothing in it switches windows, and its single pane is the Agent's
 * own process, so tmux's status bar is a row of chrome for controls that do
 * not apply — and a row the pane does not get to draw in.
 *
 * Every other session — a workspace's integrated terminal, Scratch — *is* the
 * user's tmux: they may split it, switch windows, and want the bar that says
 * where they are. DevHub declares nothing about *those*, so whatever the
 * user's own config asked for is what they get.
 *
 * tmux resolves an option's scope from its name, so a window option and a
 * session option are set the same way here.
 */
function sessionOptions(
	context: string,
): readonly (readonly [string, string])[] {
	return [
		["window-size", "latest"],
		...(context === AGENT_CONTEXT
			? ([["status", "off"]] as const)
			: ([] as const)),
	];
}

/** An Agent session's name is its id, so it is findable after a restart. */
export function agentSessionName(agentId: string): string {
	return `ag-${agentId}`;
}

/** An Agent terminal's session is named by its id, like an Agent's. */
/**
 * An Agent's own terminal's session from before the right area showed the
 * Workspace's terminal (`tm-<id>`): read only to sweep, never made.
 */
export const terminalSessionName = (terminalId: string): string =>
	`tm-${terminalId}`;

/** A pane's foreground command, as DevHub reads it. */
const PANE_COMMAND = "#{pane_current_command}";

export function workspaceDigest(root: string): string {
	return createHash("sha256").update(root, "utf8").digest("hex");
}

export function isWorkspaceSessionName(name: string, root: string): boolean {
	const digest = workspaceDigest(root);
	return (
		name === `ws-${digest.slice(0, 20)}` || name === `ws-${digest.slice(0, 32)}`
	);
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
 * The kinds of PTY: an Agent's CLI or GUI host, each a window of
 * `devhub-pty`; or a Workspace terminal's pane, which until DevHub lays its
 * terminals out itself (`docs/decisions/layout.md`, step 3) is a pane of
 * the Workspace's own session, marked where it is (`ptyMarkTerminal`).
 */
export type PtyWindowKind = "agent" | "agent-host" | "terminal";

/**
 * DevHub's ids: an Agent's uuid, or a terminal's resident id (`r…`, what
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
	/** The command line of what runs in front, for a terminal's PTY when `ps` said. */
	readonly argv?: string;
	readonly title: string;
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
			title: fields.slice(19).join(FIELD_SEPARATOR),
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
	  } {
	if (!output.success && output.stdout.byteLength === 0)
		return output.noServer ? "absent" : "wrong";
	const records = splitRecords(output.stdout);
	const first = records[0]?.split(FIELD_SEPARATOR);
	if (first === undefined || first[0] !== MARKER_RECORD)
		throw shapeFailure("no marker where the marker record should be");
	if (first[1] !== PROTOCOL_VALUE) return "wrong";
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
	return { sessions, windows, screens };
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

/** The terminal id a `tm-` session name carries, if it is one. */
export function terminalIdOfSession(name: string): string | undefined {
	if (!name.startsWith("tm-")) return undefined;
	const id = name.slice(3);
	return isUuid(id) ? id : undefined;
}

/**
 * Whether a session is the exact one an identity names.
 *
 * The whole marker tuple is compared, never a prefix of it: a session that
 * agrees about three of the four is a different session that happens to share
 * a name, and it must stay intact.
 */
export function sessionMatches(
	// The marker fields and the name, as `isMarked`: whether a listing's
	// session is the one being addressed does not depend on what it has done.
	session: SessionMarking,
	identity: TargetIdentity,
): boolean {
	return (
		session.context === identity.context &&
		session.workspaceId === identity.workspaceId &&
		session.root === identity.root &&
		session.agentId === identity.agentId
	);
}

/** Which field of a same-named session is not the one asked for, said once. */
export function mismatchDetail(
	session: SessionMarking,
	identity: TargetIdentity,
): string {
	const differs = (
		[
			["context", session.context, identity.context],
			["workspace", session.workspaceId, identity.workspaceId],
			["root", session.root, identity.root],
			["agent", session.agentId, identity.agentId],
		] as const
	)
		.filter(([, has, wants]) => has !== wants)
		.map(
			([field, has, wants]) => `${field} is ${has ?? "unset"}, not ${wants}`,
		);
	return `tmux session ${identity.sessionName} is not DevHub's: its ${differs.join("; ")}`;
}

/** What `terminalPanes` asks each pane, in the order it is read back. */
const PANE_ACTIVITY_RECORD = "pane-activity";
const PANE_ACTIVITY_FIELDS = [
	PANE_ACTIVITY_RECORD,
	"#{session_name}",
	`#{${CONTEXT_OPTION}}`,
	`#{${WORKSPACE_ID_OPTION}}`,
	`#{${AGENT_ID_OPTION}}`,
	"#{window_id}",
	"#{pane_id}",
	"#{window_active}",
	"#{session_attached}",
	"#{window_activity}",
	"#{pane_dead}",
	"#{history_size}:#{cursor_x}:#{cursor_y}",
	PANE_COMMAND,
	// Last, as in `SESSION_FIELDS`: the one value that may hold a newline.
	`#{${ROOT_OPTION}}`,
];
const PANE_ACTIVITY_FORMAT =
	PANE_ACTIVITY_FIELDS.join(FIELD_SEPARATOR) + RECORD_SEPARATOR;
const PANE_MARKER_FORMAT =
	[MARKER_RECORD, `#{${PROTOCOL_OPTION}}`].join(FIELD_SEPARATOR) +
	RECORD_SEPARATOR;

/**
 * Read what `terminalPanes` answered: the marker, then one record per pane on
 * the server.
 *
 * Only panes of sessions DevHub marked as a Workspace terminal are returned
 * (Scratch is a Workspace like any other, with a session of its own). An
 * Agent's session is an Agent, read by the Agent reconciler; the `scratch`
 * session is the server's anchor, not a terminal anybody looks at; and a
 * session DevHub did not mark is not DevHub's to report on. `marker` is
 * `wrong` for a server DevHub does not own, in which case there are no panes.
 */
export function parsePaneActivity(
	stdout: Buffer,
	contextHome: string,
): {
	readonly marker: MarkerState;
	readonly panes: PaneSample[];
	/**
	 * Every Agent terminal (`tm-` session) on the server, by id and the
	 * Workspace its marker names — what a terminal's pane is closed by when
	 * its session has ended, and what finds one whose Agent has gone. The
	 * panes in them are not in `panes`: they are drawn in the Agents region,
	 * not as a Workspace's terminal, and the Sidebar's terminal mark is about
	 * the Workspace's own session.
	 */
	readonly terminals: TerminalSessionSample[];
} {
	const records = splitRecords(stdout);
	const first = records[0]?.split(FIELD_SEPARATOR);
	if (first === undefined || first[0] !== MARKER_RECORD) {
		throw shapeFailure("no marker where the marker record should be");
	}
	if (first[1] !== PROTOCOL_VALUE) {
		return { marker: "wrong", panes: [], terminals: [] };
	}
	if (records.length - 1 > MAX_PANES) {
		throw shapeFailure("more windows or panes than DevHub will read");
	}
	const panes: PaneSample[] = [];
	const terminals = new Map<string, TerminalSessionSample>();
	for (const record of records.slice(1)) {
		const fields = record.split(FIELD_SEPARATOR);
		if (
			fields.length !== PANE_ACTIVITY_FIELDS.length ||
			fields[0] !== PANE_ACTIVITY_RECORD
		) {
			throw shapeFailure("a record of the wrong width");
		}
		const at = (index: number): string => fields[index] ?? "";
		const marking: SessionMarking = {
			name: at(1),
			context: markerValue(at(2)),
			workspaceId: markerValue(at(3)),
			agentId: agentIdMarker(markerValue(at(4))),
			root: markerValue(at(13)),
		};
		if (!isMarked(marking, contextHome)) continue;
		if (marking.context === TERMINAL_CONTEXT) {
			const id = terminalIdOfSession(marking.name);
			if (id !== undefined && marking.workspaceId !== undefined) {
				terminals.set(id, {
					terminalId: id,
					workspaceId: marking.workspaceId,
				});
			}
			continue;
		}
		if (
			marking.context !== WORKSPACE_CONTEXT ||
			marking.workspaceId === undefined
		) {
			continue;
		}
		const activity = at(9);
		panes.push({
			workspaceId: marking.workspaceId,
			window: at(5),
			pane: at(6),
			inView: at(7) === "1" && parseNumericPrefix(at(8)) > 0,
			windowActivity: /^\d+$/u.test(activity)
				? Number.parseInt(activity, 10)
				: undefined,
			dead: at(10) === "1",
			screen: at(11),
			command: at(12),
		});
	}
	return { marker: "owned", panes, terminals: [...terminals.values()] };
}

/** What `processPanes` asks each pane, in the order it is read back. */
const PROCESS_PANE_RECORD = "process-pane";
const PROCESS_PANE_FIELDS = [
	PROCESS_PANE_RECORD,
	"#{session_name}",
	`#{${CONTEXT_OPTION}}`,
	`#{${WORKSPACE_ID_OPTION}}`,
	`#{${AGENT_ID_OPTION}}`,
	"#{pane_id}",
	"#{pane_pid}",
	"#{pid}",
	// Last, as everywhere else: the one value that may hold a newline.
	`#{${ROOT_OPTION}}`,
];
const PROCESS_CLIENT_RECORD = "process-client";
const PROCESS_CLIENT_FIELDS = [
	PROCESS_CLIENT_RECORD,
	"#{client_pid}",
	"#{client_session}",
];

/** One pane DevHub marked, with the process tmux runs in it. */
export interface ProcessPane {
	/** `workspace` (a `ws-` session), `agent`, `terminal` (`tm-`), `global`. */
	readonly context: string;
	readonly workspaceId: string | undefined;
	/** The Agent of an `agent` or `terminal` session. */
	readonly agentId: string | undefined;
	readonly sessionName: string;
	readonly paneId: string;
	readonly pid: number;
}

/** One client attached to the server, and the session it shows. */
export interface ProcessClient {
	readonly pid: number;
	readonly session: string;
}

/** Who runs what on one server: what the Task Manager attributes by. */
export interface ProcessPanes {
	/** The server's own pid; absent when there is no server. */
	readonly serverPid: number | undefined;
	readonly panes: readonly ProcessPane[];
	readonly clients: readonly ProcessClient[];
}

/**
 * Read what `processPanes` answered: the marker, one record per pane, then
 * one per client.
 *
 * Only the panes of sessions DevHub marked are returned, as everywhere: a
 * session DevHub did not write is not DevHub's to name. Clients are every
 * client on the server — the server is DevHub's, so its clients are too.
 */
export function parseProcessPanes(
	stdout: Buffer,
	contextHome: string,
): { readonly marker: MarkerState } & ProcessPanes {
	const records = splitRecords(stdout);
	const first = records[0]?.split(FIELD_SEPARATOR);
	if (first === undefined || first[0] !== MARKER_RECORD) {
		throw shapeFailure("no marker where the marker record should be");
	}
	if (first[1] !== PROTOCOL_VALUE) {
		return { marker: "wrong", serverPid: undefined, panes: [], clients: [] };
	}
	if (records.length - 1 > MAX_PANES * 2) {
		throw shapeFailure("more panes or clients than DevHub will read");
	}
	let serverPid: number | undefined;
	const panes: ProcessPane[] = [];
	const clients: ProcessClient[] = [];
	for (const record of records.slice(1)) {
		const fields = record.split(FIELD_SEPARATOR);
		const at = (index: number): string => fields[index] ?? "";
		if (
			fields[0] === PROCESS_CLIENT_RECORD &&
			fields.length === PROCESS_CLIENT_FIELDS.length
		) {
			const pid = parseNumericPrefix(at(1));
			if (pid > 0) clients.push({ pid, session: at(2) });
			continue;
		}
		if (
			fields[0] !== PROCESS_PANE_RECORD ||
			fields.length !== PROCESS_PANE_FIELDS.length
		) {
			throw shapeFailure("a record of the wrong width");
		}
		const server = parseNumericPrefix(at(7));
		if (server > 0) serverPid = server;
		const marking: SessionMarking = {
			name: at(1),
			context: markerValue(at(2)),
			workspaceId: markerValue(at(3)),
			agentId: agentIdMarker(markerValue(at(4))),
			root: markerValue(at(8)),
		};
		if (!isMarked(marking, contextHome) || marking.context === undefined) {
			continue;
		}
		const pid = parseNumericPrefix(at(6));
		if (pid <= 0) continue;
		panes.push({
			context: marking.context,
			workspaceId: marking.workspaceId,
			agentId: marking.agentId === NO_AGENT ? undefined : marking.agentId,
			sessionName: marking.name,
			paneId: at(5),
			pid,
		});
	}
	return { marker: "owned", serverPid, panes, clients };
}

/** One Agent terminal's session, as the once-a-second reading names it. */
export interface TerminalSessionSample {
	readonly terminalId: string;
	readonly workspaceId: string;
}

/**
 * One tmux pane of a marked session: an Agent terminal's (the session may
 * hold several, split by the person) or a Workspace's editor terminal's.
 */
export interface MarkedPane {
	readonly workspaceId: string;
	readonly sessionName: string;
	/** tmux's `@3`. */
	readonly windowId: string;
	readonly windowIndex: number;
	/** tmux's `%12`: unique on its server, the most exact target there is. */
	readonly paneId: string;
	readonly paneIndex: number;
	/** The pane is its window's active one, and the window its session's. */
	readonly active: boolean;
	/** The window is the session's current one: the one on screen. */
	readonly windowActive: boolean;
	readonly windowName: string;
	/** The foreground process, as tmux names it. */
	readonly command: string;
	readonly title: string;
	readonly cwd: string;
	readonly dead: boolean;
	/** The server's socket, absolute: what `tmux -S` takes. */
	readonly socketPath: string;
	/**
	 * Where the pane is in its window, in cells from the top left: what "the
	 * bottom-right pane" is answered by when the person split it.
	 */
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
	/** The pane's own process (its shell), on the session's machine. */
	readonly pid: number;
}

export interface PaneTerminalPane extends MarkedPane {
	readonly terminalId: string;
}

/** A Workspace's editor-terminal pane, with what its terminal runs in front. */
export interface WorkspacePane extends MarkedPane {
	/** The foreground command line (`ssh prod`), when `ps` said. */
	readonly argv: string | undefined;
}

const TERMINAL_PANE_RECORD = "terminal-pane";
const TERMINAL_PANE_FIELDS = [
	TERMINAL_PANE_RECORD,
	"#{session_name}",
	`#{${CONTEXT_OPTION}}`,
	`#{${WORKSPACE_ID_OPTION}}`,
	`#{${AGENT_ID_OPTION}}`,
	"#{window_id}",
	"#{window_index}",
	"#{pane_id}",
	"#{pane_index}",
	"#{pane_active}",
	"#{window_active}",
	PANE_COMMAND,
	"#{pane_title}",
	"#{pane_dead}",
	"#{socket_path}",
	"#{pane_current_path}",
	"#{pane_left}",
	"#{pane_top}",
	"#{pane_width}",
	"#{pane_height}",
	"#{window_name}",
	"#{pane_pid}",
	// Last, as everywhere else: the one value that may hold a newline.
	`#{${ROOT_OPTION}}`,
];
const TERMINAL_PANE_FORMAT =
	TERMINAL_PANE_FIELDS.join(FIELD_SEPARATOR) + RECORD_SEPARATOR;

/** Read what `paneTerminals` answered: the marker, then one record per pane. */
export function parsePaneTerminals(
	stdout: Buffer,
	contextHome: string,
): { readonly marker: MarkerState; readonly panes: PaneTerminalPane[] } {
	const { marker, panes } = parseMarkedPanes(
		stdout,
		contextHome,
		TERMINAL_CONTEXT,
	);
	return {
		marker,
		panes: panes.flatMap((pane) => {
			const terminalId = terminalIdOfSession(pane.sessionName);
			return terminalId === undefined ? [] : [{ ...pane, terminalId }];
		}),
	};
}

/** The same reading, for the Workspaces' own (`ws-`) sessions' panes. */
export function parseWorkspacePanes(
	stdout: Buffer,
	contextHome: string,
): { readonly marker: MarkerState; readonly panes: MarkedPane[] } {
	return parseMarkedPanes(stdout, contextHome, WORKSPACE_CONTEXT);
}

function parseMarkedPanes(
	stdout: Buffer,
	contextHome: string,
	context: string,
): { readonly marker: MarkerState; readonly panes: MarkedPane[] } {
	const records = splitRecords(stdout);
	const first = records[0]?.split(FIELD_SEPARATOR);
	if (first === undefined || first[0] !== MARKER_RECORD) {
		throw shapeFailure("no marker where the marker record should be");
	}
	if (first[1] !== PROTOCOL_VALUE) return { marker: "wrong", panes: [] };
	if (records.length - 1 > MAX_PANES) {
		throw shapeFailure("more windows or panes than DevHub will read");
	}
	const panes: MarkedPane[] = [];
	for (const record of records.slice(1)) {
		const fields = record.split(FIELD_SEPARATOR);
		if (
			fields.length !== TERMINAL_PANE_FIELDS.length ||
			fields[0] !== TERMINAL_PANE_RECORD
		) {
			throw shapeFailure("a record of the wrong width");
		}
		const at = (index: number): string => fields[index] ?? "";
		const marking: SessionMarking = {
			name: at(1),
			context: markerValue(at(2)),
			workspaceId: markerValue(at(3)),
			agentId: agentIdMarker(markerValue(at(4))),
			root: markerValue(at(22)),
		};
		if (!isMarked(marking, contextHome)) continue;
		if (marking.context !== context || marking.workspaceId === undefined) {
			continue;
		}
		panes.push({
			workspaceId: marking.workspaceId,
			sessionName: marking.name,
			windowId: at(5),
			windowIndex: parseNumericPrefix(at(6)),
			paneId: at(7),
			paneIndex: parseNumericPrefix(at(8)),
			active: at(9) === "1" && at(10) === "1",
			windowActive: at(10) === "1",
			windowName: at(20),
			command: at(11),
			title: at(12),
			dead: at(13) === "1",
			socketPath: at(14),
			cwd: at(15),
			left: parseNumericPrefix(at(16)),
			top: parseNumericPrefix(at(17)),
			width: parseNumericPrefix(at(18)),
			height: parseNumericPrefix(at(19)),
			pid: parseNumericPrefix(at(21)),
		});
	}
	return { marker: "owned", panes };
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

function resourceCount(count: number): ResourceInspection {
	return count === 0 ? CLEAN : busy(count);
}

function cleanInspection(): TerminalInspection {
	return { process: CLEAN, extraPanes: CLEAN, extraWindows: CLEAN };
}

/**
 * `new-session -e KEY=VALUE` for each of a session's own variables.
 *
 * Sorted, so the argv a launch produces depends on what is being launched and
 * nothing else. The server's environment — the app's frozen launch environment
 * — is already what every pane inherits; these are the additions to it: the
 * session's origin, always, and an Agent profile's own variables on top.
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

function unknownInspection(reason: string): TerminalInspection {
	const unknown = unknownResource("close_terminal_unknown", reason);
	return { process: unknown, extraPanes: unknown, extraWindows: unknown };
}

/**
 * Inspection is fail-closed. A provider failure — missing executable,
 * malformed output, a version or protocol error, a timeout — is projected as an
 * unknown resource state, so a caller can never treat an unverified terminal as
 * clean. Cancellation stays an error, so lifecycle code can still tell an
 * explicit abort from an unavailable inspection.
 */
function inspectionFailure(
	failure: unknown,
	where: string,
): TerminalInspection {
	if (
		failure instanceof Error &&
		"code" in failure &&
		failure.code === "cancelled"
	) {
		throw failure;
	}
	// The provider's own words, kept. "Could not verify terminal state" is the
	// category; which tmux, on which machine, refused what is the part the
	// person reading a close confirmation can act on.
	return unknownInspection(
		`DevHub could not read the tmux${where}: ${failureText(failure)}`,
	);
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
 */
export function launchScriptText(command: AgentSessionCommand): string {
	const exec =
		command.args.length === 0
			? `exec "$SHELL" -c ${shellQuote(command.file)}`
			: `exec ${shellQuoteArgv([command.file, ...command.args])}`;
	// Each secret is read here, after the script is gone and just before the
	// program starts (`secretReaderLines`), and only from where the command
	// says it is on this machine (`profileProcess` put it there).
	const secrets = secretReaderLines(command.secrets ?? {});
	return [LAUNCH_SCRIPT_REMOVE, ...secrets, exec, ""].join("\n");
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
	 * The one user tmux config, as the path on *this Mac* where a person edits
	 * it.
	 *
	 * The path on the machine tmux runs on is the machine's answer
	 * (`Runtime.userTmuxConfig`), and it is asked for again on every bring-up
	 * rather than once when the adapter is built: a config written after DevHub
	 * started — which on a fresh machine is every config, because the dotfiles
	 * land after the first launch — was invisible to an adapter that had
	 * already resolved `/dev/null` and kept it for the life of the app.
	 */
	readonly userTmuxConfigSource?: string;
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

/**
 * What a config tmux would not load says, in tmux's own words.
 *
 * Not `tmuxRefusal`: tmux reports a config error on *stdout* — it is the
 * answer to `source-file`, not a diagnostic about running it — so a refusal
 * that reads stderr alone would say `tmux \`source-file\` failed.` and drop
 * the file and line that are the whole of the message. Either stream, because
 * which one a given tmux uses is not a thing to be right about.
 */
function configRefusal(path: string, output: CommandOutput): PortFailure {
	const said = lastStderrLine(output.stderr) ?? lastStderrLine(output.stdout);
	return portFailure("failed", {
		detail:
			said === undefined
				? `DevHub could not load the tmux config at ${path}.`
				: `DevHub could not load the tmux config at ${path}: ${said}`,
	});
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

export class TmuxTerminalRuntime {
	/** This DevHub's owner id (`TmuxTerminalRuntimeOptions.owner`). */
	readonly owner: string;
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
	private readonly userTmuxConfigSource: string;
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
	 * The server (by socket) this DevHub has stated its theme to, by pid: a
	 * server keeps what it was told for its life, so a bring-up states it to
	 * each server once, and `publishThemeEnvironment` again on a change.
	 */
	private readonly themeStatedTo = new Map<SocketName, string>();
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
		this.userTmuxConfigSource = options.userTmuxConfigSource ?? "/dev/null";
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

	setEffectiveSocket(socket: SocketName): void {
		this.effectiveSocket = socket;
	}

	/** A fresh read-only health probe: executable, protocol, current socket. */
	async recheckHealth(): Promise<boolean> {
		if (!this.effectiveSocket) return false;
		try {
			await this.preflightSync(this.socket(), new CancellationToken());
			return true;
		} catch {
			// Not a swallow: this call's whole purpose is to answer yes or no,
			// and the caller renders that answer.
			return false;
		}
	}

	/**
	 * The sessions the persisted workspaces require.
	 *
	 * Deterministic from the snapshot alone, so the set can be rebuilt after a
	 * crash without consulting any live server.
	 */
	requiredTerminalSet(
		workspaces: readonly {
			readonly workspaceId: string;
			readonly canonicalPath: string;
		}[],
	): RequiredTerminalSet {
		const sessions: OwnedSessionRecord[] = [
			{ kind: "scratch", sessionName: SCRATCH_SESSION },
		];
		for (const workspace of workspaces) {
			if (!isUuid(workspace.workspaceId)) throw portFailure("failed");
			const digest = workspaceDigest(workspace.canonicalPath);
			sessions.push({
				kind: "workspace",
				workspaceId: workspace.workspaceId,
				sessionName: `ws-${digest.slice(0, 20)}`,
			});
		}
		return requiredTerminalSet(sessions);
	}

	// --- The port surface. Each one takes the gate the Rust took. ----------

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

	async ensure(
		target: TerminalTarget,
		cancel = new CancellationToken(),
	): Promise<TerminalTarget> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			await this.ensureSyncOnSocket(this.socket(), target, cancel);
			return target;
		} finally {
			release();
		}
	}

	async inspect(
		target: TerminalTarget,
		cancel = new CancellationToken(),
	): Promise<TerminalInspection> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			return await this.inspectSync(target, cancel);
		} finally {
			release();
		}
	}

	async closeWorkspace(
		target: WorkspaceTerminalTarget,
		cancel = new CancellationToken(),
	): Promise<void> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			await this.closeSync(target, cancel);
		} finally {
			release();
		}
	}

	async inspectOwnedSessions(
		socket: SocketName,
		cancel = new CancellationToken(),
	): Promise<TerminalOwnedSessions> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			return await this.inspectOwnedSessionsSync(socket, cancel);
		} finally {
			release();
		}
	}

	async closeOwnedSession(
		socket: SocketName,
		session: OwnedSessionRecord,
		cancel = new CancellationToken(),
	): Promise<void> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			await this.closeOwnedSessionSync(socket, session, cancel);
		} finally {
			release();
		}
	}

	async ensureOnSocket(
		socket: SocketName,
		target: TerminalTarget,
		cancel = new CancellationToken(),
	): Promise<TerminalTarget> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			await this.ensureSyncOnSocket(socket, target, cancel);
			return target;
		} finally {
			release();
		}
	}

	// The transition variants below run *inside* a held transition permit, so
	// they must not take the gate again. They are the only way to touch a
	// socket that is not the effective one, which is what a socket change is.

	async transitionPreflight(
		socket: SocketName,
		cancel: CancellationToken,
	): Promise<TerminalPreflight> {
		return this.preflightSync(socket, cancel);
	}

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

	async transitionEnsureOnSocket(
		socket: SocketName,
		target: TerminalTarget,
		cancel: CancellationToken,
	): Promise<void> {
		await this.ensureSyncOnSocket(socket, target, cancel);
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

	/**
	 * `ensure` for a caller that already holds an operation permit.
	 *
	 * Attaching has to hold one permit across resolving the session *and*
	 * spawning the client, so it cannot take the gate again here.
	 */
	async ensureUnlocked(
		target: TerminalTarget,
		cancel: CancellationToken,
	): Promise<readonly SessionInfo[]> {
		return this.ensureSyncOnSocket(this.socket(), target, cancel);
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

	/**
	 * After this returns, the target's exact marked session exists, and the
	 * session list it answers is the server's as read after the last thing
	 * this did to it — so an attach points its client at a session read back
	 * by the same queue, not one listed before it was configured.
	 *
	 * A terminal is a *place*: if it is not there it is created, because that
	 * is what asking for a workspace's terminal means. An Agent is a *process*:
	 * its PTY is made once, by `ptySpawn`, with the command that is the
	 * Agent — so a missing Agent session means the Agent ended, and
	 * recreating it here would resurrect it as an empty shell wearing its name.
	 */
	private async ensureSyncOnSocket(
		socket: SocketName,
		target: TerminalTarget,
		cancel: CancellationToken,
	): Promise<readonly SessionInfo[]> {
		// Before any session is made: its panes' PATH is stated as it is.
		await this.ensurePaneTools();
		const deadline = OperationDeadline.in(this.timeoutMs);
		await this.ensureVersion(socket, cancel, deadline);
		// The bring-up's own read of the server is the listing this goes on:
		// one client, not a second `list-sessions` after it.
		const server = await this.ensureServer(socket, cancel, deadline);
		const sessions = server.sessions;
		const identity = this.targetIdentity(target, sessions);
		const existing = sessions.find(
			(session) => session.name === identity.sessionName,
		);
		if (existing) {
			if (!sessionMatches(existing, identity)) {
				throw portFailure("conflict", {
					detail: mismatchDetail(existing, identity),
				});
			}
			// The session is proven DevHub's, so its options are DevHub's to
			// state. Re-stating them here is what migrates a session created by
			// an older build, and it runs on the same path every open takes —
			// with the listing read back in the same client.
			const readBack = await this.applySessionOptions(
				socket,
				identity,
				cancel,
				deadline,
			);
			return readBack ?? sessions;
		}
		// A process, not a place: an Agent or a pane terminal that is not there
		// has ended, and recreating it would be an empty shell wearing its name.
		if (target.kind === "agent" || target.kind === "terminal") {
			throw portFailure("conflict", {
				detail: `${target.kind === "agent" ? "This Agent's" : "This terminal's"} session (${identity.sessionName}) has ended: restart it or close it`,
			});
		}
		let made: SessionInfo[];
		try {
			made = await this.createSession(
				socket,
				{
					name: identity.sessionName,
					root: identity.root,
					context: identity.context,
					workspaceId: identity.workspaceId,
					agentId: identity.agentId,
				},
				cancel,
				deadline,
			);
		} catch (failure: unknown) {
			// Two asked for the same place at once — the terminal's page
			// making its session again as it ended, and a file opened into
			// it — and the other made it first: the session is there, with
			// exactly this identity, which is all this asked for.
			const after = await this.listSessions(socket, cancel, deadline);
			const other = after.find(
				(session) => session.name === identity.sessionName,
			);
			if (other === undefined || !sessionMatches(other, identity)) {
				throw failure;
			}
			return after;
		}
		return made;
	}

	// --- Agents ------------------------------------------------------------

	// --- Pane terminals ----------------------------------------------------

	/**
	 * Start one pane terminal: a marked session running the login shell, or
	 * `command` when there is one, in `cwd` (the Workspace's root when absent).
	 *
	 * The create is the claim, as it is for an Agent: a session with this
	 * terminal's name already there is a conflict, never adopted. Answers the
	 * pane it made, read back with its whole marker tuple.
	 */
	async launchTerminal(
		target: PaneTerminalTarget,
		options: {
			readonly cwd?: string;
			readonly command?: AgentSessionCommand;
		} = {},
		cancel = new CancellationToken(),
	): Promise<PaneTerminalPane> {
		// Before the session: its PATH is stated as it is created.
		await this.ensurePaneTools();
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			await this.ensureVersion(socket, cancel, deadline);
			await this.ensureServer(socket, cancel, deadline);
			const identity = this.targetIdentity({ kind: "terminal", ...target }, []);
			await this.createSession(
				socket,
				{
					name: identity.sessionName,
					root: identity.root,
					context: identity.context,
					workspaceId: identity.workspaceId,
					agentId: identity.agentId,
					...(options.cwd === undefined ? {} : { cwd: options.cwd }),
					...(options.command === undefined
						? {}
						: { command: options.command }),
				},
				cancel,
				deadline,
			);
			const panes = await this.paneTerminalsOn(socket, cancel, deadline);
			const created =
				panes.find(
					(pane) => pane.terminalId === target.terminalId && pane.active,
				) ?? panes.find((pane) => pane.terminalId === target.terminalId);
			// A command that exited at once takes its session with it, and that
			// is a terminal that did not open rather than one to hand out.
			if (!created || created.workspaceId !== target.workspaceId) {
				throw portFailure("conflict");
			}
			return created;
		} finally {
			release();
		}
	}

	/** Every pane of every pane terminal on this machine's effective socket. */
	async paneTerminals(
		cancel = new CancellationToken(),
	): Promise<readonly PaneTerminalPane[]> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			await this.ensureVersion(socket, cancel, deadline);
			return await this.paneTerminalsOn(socket, cancel, deadline);
		} finally {
			release();
		}
	}

	private async paneTerminalsOn(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<PaneTerminalPane[]> {
		return this.markedPanesOn(socket, cancel, deadline, parsePaneTerminals);
	}

	/**
	 * Every pane of the Workspaces' editor terminals (their `ws-` sessions)
	 * on this machine's effective socket, each with the command line its
	 * terminal runs in front (`argv`) when `ps` says.
	 */
	async workspacePanes(
		cancel = new CancellationToken(),
	): Promise<readonly WorkspacePane[]> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			await this.ensureVersion(socket, cancel, deadline);
			const panes = await this.markedPanesOn(
				socket,
				cancel,
				deadline,
				parseWorkspacePanes,
			);
			const argv = await this.foregroundArgs(
				panes.map((pane) => pane.pid),
				cancel,
				deadline,
			);
			return panes.map((pane) => ({ ...pane, argv: argv.get(pane.pid) }));
		} finally {
			release();
		}
	}

	/**
	 * One tmux command line (commands joined by `;` words) on this
	 * machine's effective socket, under the operation gate: its stdout.
	 * For the `pane` / `term` port (`pane/tmuxLayout.ts`, the layout seam), which names its
	 * targets by pane and window id and reads the panes it acts on first.
	 */
	async paneCommand(
		args: readonly string[],
		cancel = new CancellationToken(),
	): Promise<string> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			const output = await this.runTmux(
				socket,
				args,
				this.contextHome,
				cancel,
				deadline,
			);
			if (!output.success) {
				const said = output.stderr.toString("utf8").trim();
				throw said === "" ? output.refusal() : new Error(said);
			}
			return output.stdout.toString("utf8");
		} finally {
			release();
		}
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
	 * Move one pane of a Workspace's editor terminal into that Workspace's
	 * Agent terminal (`join-pane`), its process running on: a split of the
	 * terminal's active pane, or — `replace`, for the fresh shell
	 * `launchTerminal` just started — in its place, the shell killed. A
	 * window the pane leaves empty closes, and a `ws-` session with it.
	 */
	async joinIntoTerminal(
		target: PaneTerminalTarget,
		paneId: string,
		replace: boolean,
		cancel = new CancellationToken(),
	): Promise<void> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			const source = (
				await this.markedPanesOn(socket, cancel, deadline, parseWorkspacePanes)
			).find((pane) => pane.paneId === paneId);
			const into = (await this.paneTerminalsOn(socket, cancel, deadline))
				.filter((pane) => pane.terminalId === target.terminalId)
				.sort((a, b) => Number(b.active) - Number(a.active));
			if (
				source?.workspaceId !== target.workspaceId ||
				into[0]?.workspaceId !== target.workspaceId
			) {
				throw portFailure("conflict");
			}
			const front = into[0].paneId;
			const output = await this.runTmux(
				socket,
				[
					"join-pane",
					"-s",
					paneId,
					"-t",
					front,
					...(replace && into.length === 1
						? [";", "kill-pane", "-t", front]
						: []),
				],
				this.contextHome,
				cancel,
				deadline,
			);
			if (!output.success) throw output.refusal();
		} finally {
			release();
		}
	}

	/**
	 * Hand an Agent terminal's windows to its Workspace's editor terminal:
	 * `move-window` into the `ws-` session (made first when it is not there,
	 * as the editor would on attach), every process running on. The `tm-`
	 * session ends with its last window.
	 */
	async moveTerminalToWorkspace(
		target: PaneTerminalTarget,
		cancel = new CancellationToken(),
	): Promise<void> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const workspace = workspaceTarget(
				target.machine,
				target.workspaceId,
				target.root,
			);
			await this.ensureSyncOnSocket(socket, workspace, cancel);
			const deadline = OperationDeadline.in(this.timeoutMs);
			const sessions = await this.listSessions(socket, cancel, deadline);
			const into = this.targetIdentity(workspace, sessions).sessionName;
			const windows = new Set(
				(await this.paneTerminalsOn(socket, cancel, deadline))
					.filter(
						(pane) =>
							pane.terminalId === target.terminalId &&
							pane.workspaceId === target.workspaceId,
					)
					.map((pane) => pane.windowId),
			);
			if (windows.size === 0) return;
			const output = await this.runTmux(
				socket,
				[...windows].flatMap((window, index) => [
					...(index === 0 ? [] : [";"]),
					"move-window",
					"-s",
					window,
					"-t",
					`${into}:`,
				]),
				this.contextHome,
				cancel,
				deadline,
			);
			if (!output.success) throw output.refusal();
		} finally {
			release();
		}
	}

	/**
	 * Open a window in a Workspace's own session, running `argv` in `cwd` (the
	 * root when absent): the session is made first when it is not there, as
	 * the editor would on attach. `argv` is one program and its words, never a
	 * shell string; the window is closed when the program ends. The new window
	 * is the session's current one, so a client attached to it shows it.
	 * Answers the window's id.
	 */
	async openWorkspaceWindow(
		target: WorkspaceTerminalTarget,
		window: {
			readonly name: string;
			readonly argv: readonly string[];
			readonly cwd?: string;
			/** Variables for the window (`new-window -e`); never logged. */
			readonly env?: Readonly<Record<string, string>>;
		},
		cancel = new CancellationToken(),
	): Promise<string> {
		// tmux reads a word that ends in `;` as its command separator (the `;`
		// is dropped and the words after it are another command), and a NUL
		// cannot be passed at all: refused, as `typeIntoTerminal` refuses a
		// lone `;`.
		const env = Object.entries(window.env ?? {}).map(
			([name, value]) => `${name}=${value}`,
		);
		if (
			window.argv.length === 0 ||
			[...window.argv, ...env].some(
				(word) => word.includes("\0") || word.endsWith(";"),
			)
		) {
			throw portFailure("failed", {
				detail: "tmux cannot be given a window command word that ends in ';'",
			});
		}
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const workspace = workspaceTarget(
				target.machine,
				target.workspaceId,
				target.root,
			);
			const sessions = await this.ensureSyncOnSocket(socket, workspace, cancel);
			const deadline = OperationDeadline.in(this.timeoutMs);
			const session = this.targetIdentity(workspace, sessions).sessionName;
			const output = await this.runTmux(
				socket,
				[
					"new-window",
					"-P",
					"-F",
					"#{window_id}",
					"-t",
					`${session}:`,
					"-n",
					window.name,
					"-c",
					window.cwd ?? target.root,
					...env.flatMap((pair) => ["-e", pair]),
					"--",
					...window.argv,
				],
				this.contextHome,
				cancel,
				deadline,
			);
			if (!output.success) throw output.refusal();
			return output.stdout.toString("utf8").trim();
		} finally {
			release();
		}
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

	private async markedPanesOn<Pane>(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
		parse: (
			stdout: Buffer,
			contextHome: string,
		) => { readonly marker: MarkerState; readonly panes: Pane[] },
	): Promise<Pane[]> {
		const output = await this.runTmux(
			socket,
			[
				"display-message",
				"-p",
				PANE_MARKER_FORMAT,
				";",
				"list-panes",
				"-a",
				"-F",
				TERMINAL_PANE_FORMAT,
			],
			this.contextHome,
			cancel,
			deadline,
		);
		if (!output.success) {
			if (output.noServer) return [];
			if (output.stdout.byteLength === 0) throw portFailure("conflict");
			throw output.refusal();
		}
		const { marker, panes } = parse(output.stdout, this.contextHome);
		if (marker === "wrong") throw portFailure("conflict");
		return panes;
	}

	/**
	 * Type a line into a pane terminal's shell and press Return: the
	 * command runs *in* the shell, so the terminal is still there, with its
	 * output, when the command ends.
	 *
	 * The pane is read back first, in the same held permit, and must be this
	 * terminal's: a keystroke typed into the wrong pane cannot be taken back.
	 * `-l` sends the text as literal characters, never as key names.
	 */
	async typeIntoTerminal(
		target: PaneTerminalTarget,
		text: string,
		cancel = new CancellationToken(),
	): Promise<void> {
		// A lone `;` is tmux's command separator when it is a whole argument,
		// and a line with a NUL cannot be typed at all.
		if (text === ";" || text.includes("\0")) throw portFailure("failed");
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			const panes = await this.paneTerminalsOn(socket, cancel, deadline);
			const pane =
				panes.find(
					(candidate) =>
						candidate.terminalId === target.terminalId && candidate.active,
				) ??
				panes.find((candidate) => candidate.terminalId === target.terminalId);
			if (!pane || pane.workspaceId !== target.workspaceId) {
				throw portFailure("conflict");
			}
			const output = await this.runTmux(
				socket,
				[
					"send-keys",
					"-t",
					pane.paneId,
					"-l",
					"--",
					text,
					";",
					"send-keys",
					"-t",
					pane.paneId,
					"Enter",
				],
				this.contextHome,
				cancel,
				deadline,
			);
			if (!output.success) throw output.refusal();
		} finally {
			release();
		}
	}

	/** Kill one pane terminal's session, by the exact-record rule. */
	async closeTerminal(
		target: PaneTerminalTarget,
		cancel = new CancellationToken(),
	): Promise<void> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			await this.closeOwnedSessionSync(
				this.socket(),
				{
					kind: "terminal",
					terminalId: target.terminalId,
					workspaceId: target.workspaceId,
					sessionName: terminalSessionName(target.terminalId),
				},
				cancel,
			);
		} finally {
			release();
		}
	}

	/**
	 * Every pane of every Workspace terminal session on this server, with its
	 * foreground command, its output signals and whether it is on screen — one
	 * tmux invocation (`list-panes -a`), whatever the number of sessions,
	 * windows and panes. See `paneActivity.ts` for the rule and
	 * `model/terminalActivity.ts` for what is made of it.
	 *
	 * No server is no terminals, not a failure. A server DevHub does not own is
	 * the usual fail-closed conflict.
	 */
	async terminalPanes(cancel = new CancellationToken()): Promise<{
		readonly panes: readonly PaneSample[];
		readonly terminals: readonly TerminalSessionSample[];
	}> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			await this.ensureVersion(socket, cancel, deadline);
			const output = await this.runTmux(
				socket,
				[
					"display-message",
					"-p",
					PANE_MARKER_FORMAT,
					";",
					"list-panes",
					"-a",
					"-F",
					PANE_ACTIVITY_FORMAT,
				],
				this.contextHome,
				cancel,
				deadline,
			);
			if (!output.success) {
				// The server went away (or was never there): nothing is on it.
				if (output.noServer) return { panes: [], terminals: [] };
				if (output.stdout.byteLength === 0) throw portFailure("conflict");
				throw output.refusal();
			}
			const { marker, panes, terminals } = parsePaneActivity(
				output.stdout,
				this.contextHome,
			);
			if (marker === "wrong") throw portFailure("conflict");
			return { panes, terminals };
		} finally {
			release();
		}
	}

	/**
	 * Every marked pane's process, every client's, and the server's own pid,
	 * in one tmux client — what the Task Manager attributes processes by.
	 *
	 * No server is nothing on it, not a failure.
	 */
	async processPanes(cancel = new CancellationToken()): Promise<ProcessPanes> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			const output = await this.runTmux(
				socket,
				[
					"display-message",
					"-p",
					PANE_MARKER_FORMAT,
					";",
					"list-panes",
					"-a",
					"-F",
					PROCESS_PANE_FIELDS.join(FIELD_SEPARATOR) + RECORD_SEPARATOR,
					";",
					"list-clients",
					"-F",
					PROCESS_CLIENT_FIELDS.join(FIELD_SEPARATOR) + RECORD_SEPARATOR,
				],
				this.contextHome,
				cancel,
				deadline,
			);
			if (!output.success) {
				if (output.noServer || output.stdout.byteLength === 0) {
					return { serverPid: undefined, panes: [], clients: [] };
				}
				throw output.refusal();
			}
			const { marker, ...panes } = parseProcessPanes(
				output.stdout,
				this.contextHome,
			);
			if (marker === "wrong") throw portFailure("conflict");
			return panes;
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
	 * Start one PTY: its window, made and marked by one client queue (so it
	 * is never seen half-owned) and read back before it is called started.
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
			await this.ensureServer(socket, cancel, deadline);
			await this.checkPtyRoot(spec.root);
			if ((await this.markerState(socket, cancel, deadline)) !== "owned") {
				throw portFailure("conflict");
			}
			const before = await this.ptyWindows(socket, cancel, deadline);
			if (before.some((window) => window.id === spec.id)) {
				throw portFailure("conflict", {
					detail: `A PTY ${spec.id} is already there: DevHub never takes one over by its id`,
				});
			}
			const environment = envArguments({
				...this.ptyEnvironment(spec),
				...spec.command?.env,
			});
			const launch =
				spec.command === undefined
					? undefined
					: await this.launchScript(spec.command);
			const program = launch === undefined ? [] : ["--", ...launch.argv];
			const target = ptyWindowTarget(spec.id);
			const marks = [
				...ptyWindowMarks(target, {
					id: spec.id,
					owner: this.owner,
					workspaceId: spec.workspaceId,
					kind: spec.kind,
				}),
				...(spec.keepAfterExit
					? [";", "set-option", "-w", "-t", target, "remain-on-exit", "on"]
					: []),
				// An Agent's pane starts with no title at all (see
				// `createSession`): an empty title is one that has not spoken.
				";",
				"select-pane",
				"-t",
				target,
				"-T",
				"",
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
				...marks,
			];
			let output: TmuxOutput;
			try {
				const there = await this.ptySessionThere(socket, cancel, deadline);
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
			if (!output.success) {
				await this.settleLaunch(
					launch,
					await this.ptyTaken(socket, spec.id, cancel),
				);
				throw output.refusal();
			}
			const made = (await this.ptyWindows(socket, cancel, deadline)).find(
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
					"",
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
	 */
	async ptyList(
		screensOf: readonly string[],
		cancel = new CancellationToken(),
	): Promise<PtyWindowListing> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			await this.ensureVersion(socket, cancel, deadline);
			const wanted = screensOf
				.filter(isPtyWindowId)
				.slice(0, MAX_CAPTURES_PER_ROUND);
			const read = () =>
				this.runTmux(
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
			let answer = readPtyListing(await read(), wanted);
			if (answer === "absent") return { windows: [], screens: new Map() };
			if (answer === "wrong") throw portFailure("conflict");
			const own = answer.sessions.filter(
				(session) =>
					session.context === AGENT_CONTEXT &&
					isMarked(session, this.contextHome) &&
					session.owner === this.owner,
			);
			if (own.length > 0) {
				await this.ptyAdoptSessions(socket, own, cancel, deadline);
				answer = readPtyListing(await read(), wanted);
				if (answer === "absent") return { windows: [], screens: new Map() };
				if (answer === "wrong") throw portFailure("conflict");
			}
			const windows = answer.windows.filter(
				(window) => window.owner === this.owner || window.owner === undefined,
			);
			// A terminal's command line is what `pane list` says it runs.
			const argv = await this.foregroundArgs(
				windows
					.filter((window) => window.kind === "terminal")
					.map((window) => window.pid),
				cancel,
				deadline,
			);
			return {
				windows: windows.map((window) => {
					const line =
						window.kind === "terminal" ? argv.get(window.pid) : undefined;
					return line === undefined ? window : { ...window, argv: line };
				}),
				screens: answer.screens,
			};
		} finally {
			release();
		}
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
	 * same owner; the session, empty, ends by itself. Only sessions whose
	 * marker tuple is an Agent's; the caller decides whose (`ptyList` moves
	 * this DevHub's own, the sweep those from before owners its model names).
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
				owner: session.owner,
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
	 * Mark a pane of a Workspace's terminal session as a PTY of DevHub's:
	 * its resident id (`r…`), this DevHub, its Workspace, `terminal`. The
	 * pane is named by tmux's id, read in the same call that found it
	 * (`pane/tmuxLayout.ts`), and only one that carries no id yet.
	 */
	async ptyMarkTerminal(
		pane: string,
		id: string,
		workspaceId: string,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (!/^%[0-9]+$/u.test(pane) || !/^r[a-z0-9]{8}$/u.test(id))
			throw portFailure("failed");
		const release = await this.gate.acquireOperation(cancel);
		try {
			const socket = this.socket();
			const deadline = OperationDeadline.in(this.timeoutMs);
			const output = await this.runTmux(
				socket,
				[
					[PTY_OPTION, id],
					[PTY_OWNER_OPTION, this.owner],
					[PTY_WORKSPACE_OPTION, workspaceId],
					[PTY_KIND_OPTION, "terminal"],
				].flatMap(([option, value], i) => [
					...(i === 0 ? [] : [";"]),
					"set-option",
					"-p",
					"-t",
					pane,
					option ?? "",
					value ?? "",
				]),
				this.contextHome,
				cancel,
				deadline,
			);
			if (!output.success) throw output.refusal();
		} finally {
			release();
		}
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

	/** Every window of `devhub-pty`, whoever's. */
	private async ptyWindows(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<PtyWindow[]> {
		const output = await this.runTmux(
			socket,
			["list-panes", "-a", "-f", PTY_MARKED_FILTER, "-F", PTY_WINDOW_FORMAT],
			this.contextHome,
			cancel,
			deadline,
		);
		if (!output.success) {
			if (output.noServer) return [];
			throw output.refusal();
		}
		return ptyWindowsFrom(splitRecords(output.stdout));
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
			console.error(
				`[devhub] after a failed start, DevHub could not read whether PTY ${id} is there${this.where}: ${failureText(failure)}`,
			);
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

	/** What a PTY's program is told of where it runs (`DEVHUB_ORIGIN`). */
	/**
	 * A PTY's variables: where it is (`DEVHUB_ORIGIN`: an Agent's, or its
	 * Workspace's for a terminal pane) and, for a pane, its id
	 * (`DEVHUB_PANE`), which the `devhub` run in it sends as `self`.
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
			...(terminal ? { [DEVHUB_PANE]: spec.id } : {}),
		};
	}

	/** Every process under `roots`, read before they are ended. */
	private async treeOf(
		roots: readonly number[],
		what: string,
		cancel: CancellationToken,
	): Promise<readonly number[]> {
		const answer = await this.host.exec({
			argv: ["/bin/sh", "-c", TREE_SCRIPT, "devhub-tree", ...roots.map(String)],
			cwd: this.contextHome,
			env: this.tmuxEnvironment(),
			deadline: OperationDeadline.in(this.timeoutMs),
			cancel,
			limits: TMUX_LIMITS,
		});
		const tree = treePids(answer.stdout.toString("utf8"));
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
		if (expected.kind === "scratch") {
			return sessionMatches(session, this.targetIdentity(SCRATCH_TARGET, []));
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
		// A PTY is a window, never a session of its own; its session is the
		// server's and is never matched to be closed.
		if (expected.kind === "pty" || expected.kind === "pty-session")
			return false;
		return (
			session.context === WORKSPACE_CONTEXT &&
			session.workspaceId === expected.workspaceId &&
			session.agentId === NO_AGENT &&
			isWorkspaceSessionName(expected.sessionName, root)
		);
	}

	private async inspectSync(
		target: TerminalTarget,
		cancel: CancellationToken,
	): Promise<TerminalInspection> {
		const deadline = OperationDeadline.in(this.timeoutMs);
		try {
			const socket = this.socket();
			await this.ensureVersion(socket, cancel, deadline);
			const { marker, sessions } = await this.inventory(
				socket,
				cancel,
				deadline,
			);
			if (marker === "absent") return cleanInspection();
			if (marker === "wrong") {
				return unknownInspection(
					`The tmux server${this.where} is not the one DevHub started, so DevHub will not speak for what is in it.`,
				);
			}
			const identity = this.targetIdentity(target, sessions);
			const session = sessions.find(
				(candidate) => candidate.name === identity.sessionName,
			);
			if (!session) return cleanInspection();
			if (!sessionMatches(session, identity)) {
				return unknownInspection(
					`A tmux session${this.where} already has the name DevHub uses for this workspace, and it is not DevHub's.`,
				);
			}
			const { windows, panes } = await this.listWindowsAndPanes(
				socket,
				session.name,
				cancel,
				deadline,
			);
			return {
				process: resourceCount(
					panes.filter((pane) => !this.isConfiguredShellCommand(pane)).length,
				),
				extraPanes: resourceCount(Math.max(0, panes.length - 1)),
				extraWindows: resourceCount(Math.max(0, windows - 1)),
			};
		} catch (failure: unknown) {
			return inspectionFailure(failure, this.where);
		}
	}

	/** Every process of a session's panes and everything descended from them (`TREE_SCRIPT`). */
	private async sessionTree(
		socket: SocketName,
		sessionName: string,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<readonly number[]> {
		const panes = await this.runTmux(
			socket,
			["list-panes", "-s", "-t", sessionName, "-F", "#{pane_pid}"],
			this.contextHome,
			cancel,
			deadline,
		);
		if (!panes.success) throw panes.refusal();
		const roots = treePids(panes.stdout.toString("utf8"));
		if (roots.length === 0) return [];
		const answer = await this.host.exec({
			argv: ["/bin/sh", "-c", TREE_SCRIPT, "devhub-tree", ...roots.map(String)],
			cwd: this.contextHome,
			env: this.tmuxEnvironment(),
			// Its own: `ps` on a remote machine is a round trip beyond tmux's.
			deadline: OperationDeadline.in(this.timeoutMs),
			cancel,
			limits: TMUX_LIMITS,
		});
		const tree = treePids(answer.stdout.toString("utf8"));
		// A `ps` that could not be read lists nothing, which would read as a
		// session that started nothing: the panes' own processes are there.
		if (answer.code !== 0 || tree.length === 0) {
			throw portFailure("failed", {
				detail: `DevHub could not read which processes ${sessionName} started: ${answer.stderr.toString("utf8").trim() || `ps listed none of its panes' processes (exit ${String(answer.code ?? answer.signal)})`}`,
			});
		}
		return tree;
	}

	/**
	 * Stop what is still running of `pids` (`REAP_SCRIPT`), with a deadline of
	 * its own: the grace before SIGKILL is longer than a tmux command's. What
	 * survives is a failure that names it, never let go.
	 */
	private async reapTree(
		pids: readonly number[],
		cancel: CancellationToken,
	): Promise<void> {
		if (pids.length === 0) return;
		const answer = await this.host.exec({
			argv: ["/bin/sh", "-c", REAP_SCRIPT, "devhub-reap", ...pids.map(String)],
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

	private async closeSync(
		target: WorkspaceTerminalTarget,
		cancel: CancellationToken,
	): Promise<void> {
		const socket = this.socket();
		const deadline = OperationDeadline.in(this.timeoutMs);
		await this.ensureVersion(socket, cancel, deadline);
		const { marker, sessions } = await this.inventory(socket, cancel, deadline);
		if (marker === "absent") return;
		if (marker === "wrong") throw portFailure("conflict");
		const identity = this.workspaceIdentity(target, sessions);
		const existing = sessions.find(
			(session) => session.name === identity.sessionName,
		);
		if (!existing) return;
		if (!sessionMatches(existing, identity)) {
			throw portFailure("conflict");
		}
		// Re-inspect immediately before the destructive command. A session may
		// have been replaced, or its ownership metadata changed, since the
		// first probe; never kill a mismatched resource.
		const { marker: recheck, sessions: currentSessions } = await this.inventory(
			socket,
			cancel,
			deadline,
		);
		if (recheck === "absent") return;
		if (recheck === "wrong") throw portFailure("conflict");
		const current = currentSessions.find(
			(session) => session.name === identity.sessionName,
		);
		if (!current) return;
		if (!sessionMatches(current, identity)) {
			throw portFailure("conflict");
		}
		const output = await this.runTmux(
			socket,
			["kill-session", "-t", identity.sessionName],
			identity.root,
			cancel,
			deadline,
		);
		if (!output.success) throw output.refusal();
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
	 * The server up, configured and Scratch there, answering what it read of
	 * the server — marker, config digest, pid and session list in one client
	 * (`inventory`) — as of after the last thing it did.
	 */
	private async bringServerUp(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<Inventory> {
		// Asked of the machine here and not when the adapter was built, so that
		// the config this bring-up applies is the one on disk now. For a host
		// this is also the copy going across, which is why it is one call and
		// not a path plus a separate delivery.
		const config = await this.host.userTmuxConfig(this.userTmuxConfigSource);
		let server = await this.inventory(socket, cancel, deadline);
		if (server.marker === "wrong") throw portFailure("conflict");
		if (server.marker === "absent") {
			await this.bootstrapAbsentServer(socket, config, cancel, deadline);
			server = await this.inventory(socket, cancel, deadline);
			if (server.marker !== "owned") throw portFailure("conflict");
		}
		// Before Scratch and before any session this bring-up goes on to make:
		// a session created under the wrong config is a pane whose shell, keys
		// and status line are not the ones the person asked for.
		await this.applyUserConfig(
			socket,
			config,
			server.configDigest ?? "",
			cancel,
			deadline,
		);
		// A server started by an earlier DevHub was started with that DevHub's
		// theme; this one's is stated before any pane it goes on to make —
		// once per server, which keeps it for its life.
		const pid = server.serverPid ?? "";
		if (pid === "" || this.themeStatedTo.get(socket) !== pid) {
			await this.stateThemeEnvironment(socket, cancel, deadline);
			if (pid !== "") this.themeStatedTo.set(socket, pid);
		}
		// Scratch is the *app's* terminal, not a folder's, and the app runs on
		// one machine. A host's tmux got one too, because this ran on every
		// machine's adapter — a session nothing on that host will ever attach
		// to, in a directory chosen here, left behind for the life of the
		// server. Only workspace and Agent sessions belong on a host.
		if (this.machine === "local") {
			server = await this.ensureScratch(socket, server, cancel, deadline);
		}
		return server;
	}

	/**
	 * Verify the complete Scratch identity after every bootstrap or attach.
	 *
	 * A marker alone is not ownership: an existing partial or mismatched
	 * `scratch` session is opaque and must never be repaired in place. If the
	 * exact session is absent on an otherwise-owned server, create it through
	 * the same metadata chain and read it back again.
	 */
	private async ensureScratch(
		socket: SocketName,
		server: Inventory,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<Inventory> {
		const home = this.contextHome;
		const identity = this.targetIdentity(SCRATCH_TARGET, []);
		const { marker, sessions } = server;
		const scratch = sessions.find(
			(session) => session.name === SCRATCH_SESSION,
		);
		if (scratch) {
			if (marker !== "owned" || !sessionMatches(scratch, identity)) {
				throw portFailure("conflict", {
					detail:
						marker !== "owned"
							? `the tmux server's marker is ${marker}, not DevHub's`
							: mismatchDetail(scratch, identity),
				});
			}
			return server;
		}
		await this.createSession(
			socket,
			{
				name: SCRATCH_SESSION,
				root: home,
				context: GLOBAL_CONTEXT,
				workspaceId: GLOBAL_ID,
				agentId: NO_AGENT,
			},
			cancel,
			deadline,
		);
		const readBack = await this.inventory(socket, cancel, deadline);
		const created = readBack.sessions.find(
			(session) => session.name === SCRATCH_SESSION,
		);
		if (
			readBack.marker !== "owned" ||
			!created ||
			!sessionMatches(created, identity)
		) {
			throw portFailure("conflict");
		}
		return readBack;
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

	targetIdentity(
		target: TerminalTarget,
		sessions: readonly SessionInfo[],
	): TargetIdentity {
		if (target.kind === "scratch") {
			return {
				sessionName: SCRATCH_SESSION,
				root: this.contextHome,
				workspaceId: GLOBAL_ID,
				context: GLOBAL_CONTEXT,
				agentId: NO_AGENT,
			};
		}
		if (target.kind === "agent") {
			// No fallback name. An Agent id is unique by construction, so a
			// collision is not a name that is taken — it is a second session
			// claiming to be the same Agent, and renaming around it would hide
			// exactly the thing worth stopping for.
			if (!isUuid(target.agentId) || !isAbsolute(target.root)) {
				throw portFailure("failed");
			}
			return {
				sessionName: agentSessionName(target.agentId),
				root: target.root,
				workspaceId: target.workspaceId,
				context: AGENT_CONTEXT,
				agentId: target.agentId,
			};
		}
		if (target.kind === "resident")
			throw portFailure("failed", {
				detail: `pane ${target.residentId} is a PTY of the PTY session, not a session of its own`,
			});
		if (target.kind === "terminal") {
			// Named by its id, with no fallback, for the Agent's reason: a
			// collision is a second session claiming to be this terminal.
			if (
				!isUuid(target.terminalId) ||
				!isUuid(target.workspaceId) ||
				!isAbsolute(target.root)
			) {
				throw portFailure("failed");
			}
			return {
				sessionName: terminalSessionName(target.terminalId),
				root: target.root,
				workspaceId: target.workspaceId,
				context: TERMINAL_CONTEXT,
				agentId: NO_AGENT,
			};
		}
		return this.workspaceIdentity(target, sessions);
	}

	/**
	 * A workspace session's name is a digest of its root, so it is the same
	 * name on every launch. The longer name exists only for the case where the
	 * short one is already taken by a session that is not this workspace's.
	 */
	private workspaceIdentity(
		target: WorkspaceTerminalTarget,
		sessions: readonly SessionInfo[],
	): TargetIdentity {
		const root = target.root;
		if (!isAbsolute(root)) throw portFailure("failed");
		const workspaceId = target.workspaceId;
		const digest = workspaceDigest(root);
		const short = `ws-${digest.slice(0, 20)}`;
		const long = `ws-${digest.slice(0, 32)}`;
		const identityFor = (name: string): TargetIdentity => ({
			sessionName: name,
			root,
			workspaceId,
			context: WORKSPACE_CONTEXT,
			agentId: NO_AGENT,
		});
		const expected = (name: string): boolean | undefined => {
			const session = sessions.find((candidate) => candidate.name === name);
			return session ? sessionMatches(session, identityFor(name)) : undefined;
		};
		const shortState = expected(short);
		if (shortState === undefined || shortState) return identityFor(short);
		const longState = expected(long);
		if (longState === undefined || longState) return identityFor(long);
		throw portFailure("conflict");
	}

	/**
	 * State a marked session's own options on a session already proven owned,
	 * answering the session list read back after them (nothing to state:
	 * `undefined`).
	 */
	private async applySessionOptions(
		socket: SocketName,
		identity: TargetIdentity,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<SessionInfo[] | undefined> {
		const options = sessionOptions(identity.context);
		const environment = this.paneEnvironmentForExistingSession();
		const commands = [
			...options.map(([option, value]) => [
				"set-option",
				"-t",
				identity.sessionName,
				option,
				value,
			]),
			...Object.entries(environment).map(([name, value]) => [
				"set-environment",
				"-t",
				identity.sessionName,
				name,
				value,
			]),
		];
		if (commands.length === 0) return undefined;
		// The listing is read back in the same client, after the options:
		// what the attach that follows points its client at.
		const args = [...commands, ["list-sessions", "-F", SESSION_FORMAT]].flatMap(
			(command, index) => [...(index === 0 ? [] : [";"]), ...command],
		);
		activityCounters.record(COUNTER.tmuxListSessions);
		const output = await this.runTmux(
			socket,
			args,
			this.contextHome,
			cancel,
			deadline,
		);
		if (!output.success) throw output.refusal();
		return sessionsFrom(parseRecords(output.stdout, SESSION_FIELDS.length));
	}

	/**
	 * What a session made before the pane tools were written — by an older
	 * build, or a server that outlived DevHub — is given now, so a pane made
	 * in it from here on (a window or split from tmux's own keys among them)
	 * has them as a pane DevHub makes would: their variable and zsh's
	 * `ZDOTDIR`, and the PATH with their directory in front. tmux
	 * gives a pane made by an attached client the session's PATH (the
	 * client's only for a session it is creating), so the session states it.
	 * A shell already running in such a pane keeps what it started with.
	 */
	private paneEnvironmentForExistingSession(): Record<string, string> {
		const shim = this.paneToolsEnvironment();
		if (Object.keys(shim).length === 0) return {};
		const path = this.tmuxEnvironment()["PATH"];
		return {
			...shim,
			...(path === undefined || path.length === 0 ? {} : { PATH: path }),
		};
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
	 * The PATH a pane DevHub creates gets: the pane tools (DevHub's `tmux`,
	 * the clipboard tools) in front on every machine (`ensurePaneTools`), and
	 * on a host DevHub's own
	 * `devhub` after them.
	 *
	 * The `tmux` is not a preference. The pane is in DevHub's server, and a
	 * `tmux` found further down the PATH — a host's own, Ubuntu's 3.4 — is a
	 * client of another version talking to it. The binary's own directory
	 * would not stay first through a person's startup files; the shim's is
	 * kept first by zsh's hook (`paneToolsZshenv`), so it is there.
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
	 * Write the pane tools on this machine, if they are not written yet:
	 * DevHub's `tmux` (`paneTmuxScript`) — what makes a pane's `tmux`, and a
	 * binding's, a popup's, DevHub's own rather than the PATH's — the
	 * clipboard tools, and zsh's `.zshenv`; whether they are there. From then
	 * on the directory is in front of every pane's PATH (`panePath`). The
	 * `nvim` an older DevHub put in this directory, with its two files, is
	 * removed: a shell started before still has the directory on its PATH,
	 * and `nvim` there is to be the person's own. A directory DevHub cannot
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
				const clipboard = await this.writeClipboardShims(shim.directory);
				await this.host.writeTextFile(
					join(shim.directory, "tmux"),
					paneTmuxScript(
						this.tmuxPath(),
						clipboard ? join(shim.directory, "pbpaste") : undefined,
					),
					0o755,
				);
				for (const stale of ["nvim", "nvim-shim.json", "nvim-keys.lua"])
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
	private async launchScript(command: AgentSessionCommand): Promise<{
		readonly file: OneShotFile;
		readonly argv: readonly string[];
	}> {
		for (const argument of [command.file, ...command.args]) {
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

	/**
	 * Whether a session of this name is there, asked after a create that
	 * failed — on its own deadline, because the create's may be what ran out.
	 * Not knowing is `undefined`, with why in the log: the create's own
	 * failure is the one the caller reports.
	 */
	private async sessionThere(
		socket: SocketName,
		name: string,
		cancel: CancellationToken,
	): Promise<boolean | undefined> {
		try {
			const sessions = await this.listSessions(
				socket,
				cancel,
				OperationDeadline.in(this.timeoutMs),
			);
			return sessions.some((session) => session.name === name);
		} catch (failure: unknown) {
			// A create in flight as the shutdown lets go of the runtimes fails on
			// that, and so does this look after it (`shell/lifecycle.ts`): it is
			// the quit's, as `refuse` says a terminal request's. Before that, or
			// after a shutdown past its deadline, not knowing is a failure.
			const said = `after a failed create, DevHub could not read whether ${name} is there${this.where}: ${failureText(failure)}`;
			if (runtimesLetGo()) console.log(`[devhub] quit: ${said}`);
			else console.error(`[devhub] ${said}`);
			return undefined;
		}
	}

	/** Answers the session list, read back in the same client as the create. */
	private async createSession(
		socket: SocketName,
		spec: SessionSpec,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<SessionInfo[]> {
		if ((await this.host.stat(spec.root)) !== "directory") {
			throw portFailure("root_missing");
		}
		if (
			spec.cwd !== undefined &&
			(!isAbsolute(spec.cwd) ||
				(await this.host.stat(spec.cwd)) !== "directory")
		) {
			throw portFailure("root_missing");
		}
		if ((await this.markerState(socket, cancel, deadline)) !== "owned") {
			throw portFailure("conflict");
		}
		let canonical: string;
		try {
			canonical = await this.host.realpath(spec.root);
		} catch (failure: unknown) {
			throw portFailure("root_inaccessible", { cause: failure });
		}
		// The root is identity. A path that canonicalises to somewhere else is
		// a different directory, and the session must not claim to be its.
		if (canonical !== spec.root) {
			throw portFailure("conflict", {
				detail: `tmux session ${spec.name} was asked for at ${spec.root}, which resolves to ${canonical}: a session's root must be its canonical path`,
			});
		}
		// One client queue creates the session and writes its whole marker
		// tuple, so a session can never be observed half-owned. The command,
		// where there is one, is the session's own: tmux runs it in the pane
		// and destroys the session when it exits, which is what makes an Agent
		// row disappear the moment its process does. It reaches tmux as a
		// script (`launchScript`), never as its argv.
		// The session environment is applied whether or not there is a
		// command, because it is about the *session* — what a pane in it
		// belongs to — and a Workspace terminal is as much a pane as an Agent
		// is. A profile's own variables go on top of it, so a profile can never
		// quietly take the origin's name. Composed before the script is
		// written, so nothing between the two can throw.
		const environment = envArguments({
			...this.sessionEnvironment(spec),
			...spec.command?.env,
		});
		const launch =
			spec.command === undefined
				? undefined
				: await this.launchScript(spec.command);
		const args = [
			"new-session",
			"-d",
			"-s",
			spec.name,
			"-c",
			spec.cwd ?? spec.root,
			...environment,
			...(launch === undefined ? [] : ["--", ...launch.argv]),
			";",
			"set-option",
			"-t",
			spec.name,
			CONTEXT_OPTION,
			spec.context,
			";",
			"set-option",
			"-t",
			spec.name,
			WORKSPACE_ID_OPTION,
			spec.workspaceId,
			";",
			"set-option",
			"-t",
			spec.name,
			ROOT_OPTION,
			spec.root,
			";",
			"set-option",
			"-t",
			spec.name,
			AGENT_ID_OPTION,
			spec.agentId,
			";",
			"set-option",
			"-t",
			spec.name,
			OWNER_OPTION,
			this.owner,
			// An Agent's pane starts with no title at all.
			//
			// tmux gives a new pane a default title — the host name — and the
			// Agent's own words arrive later, as the OSC its program prints. So
			// "has this Agent said anything?" used to be answered by comparing
			// against whatever the title happened to be the first time DevHub
			// looked, which is a race with the Agent's startup: read a moment
			// early and the host name is the baseline, so everything the Agent
			// ever sets counts as a word; read a moment late and the Agent's
			// own first title becomes the baseline, so it is silent for the
			// rest of its life. Same Agent, opposite behaviour, decided by
			// timing — and re-decided on every restart.
			//
			// Blanking it here states the baseline instead of guessing it: an
			// empty title is an Agent that has not spoken, and anything else is
			// the Agent speaking. Only Agents, because a workspace's window
			// name is `#{pane_title}` under tmux's `automatic-rename`, and the
			// person's own terminals should keep the names tmux gives them.
			...(spec.context === AGENT_CONTEXT
				? [";", "select-pane", "-t", spec.name, "-T", ""]
				: []),
			// The session's own options join the same sequence, so a session is
			// never observed owned but not yet configured.
			...sessionOptions(spec.context).flatMap(([option, value]) => [
				";",
				"set-option",
				"-t",
				spec.name,
				option,
				value,
			]),
			// Read back by the same client: no separate listing after it.
			";",
			"list-sessions",
			"-F",
			SESSION_FORMAT,
		];
		let output: TmuxOutput;
		try {
			// The last read before creating a session. The earlier check protects
			// path validation; this one keeps a server that changed marker state
			// while argv was being prepared from receiving a mutating command.
			if ((await this.markerState(socket, cancel, deadline)) !== "owned") {
				throw portFailure("conflict");
			}
			output = await this.runTmux(
				socket,
				args,
				this.contextHome,
				cancel,
				deadline,
			);
		} catch (failure: unknown) {
			// Leave a possibly-created session for exact reconciliation. A blind
			// kill could destroy a concurrent or unknown resource.
			await this.settleLaunch(
				launch,
				launch && (await this.sessionThere(socket, spec.name, cancel)),
			);
			throw failure;
		}
		if (!output.success) {
			// A conflict only when a session of that name is there (the create
			// is the claim, and another got it first); otherwise tmux's own
			// refusal, in its words — and when DevHub cannot tell, still that.
			const there = await this.sessionThere(socket, spec.name, cancel);
			await this.settleLaunch(launch, there);
			const refusal = output.refusal();
			throw there === true
				? portFailure("conflict", { detail: refusal.detail })
				: refusal;
		}
		activityCounters.record(COUNTER.tmuxListSessions);
		const sessions = sessionsFrom(
			parseRecords(output.stdout, SESSION_FIELDS.length),
		);
		if (this.machine !== "local" && spec.name !== SCRATCH_SESSION) {
			await this.retireRemoteAnchor(socket, cancel, deadline);
			return sessions.filter((session) => session.name !== SCRATCH_SESSION);
		}
		return sessions;
	}

	/**
	 * Take the bootstrap's anchor session off a machine that is not this one.
	 *
	 * A tmux server with no sessions exits, so the config that starts one has
	 * to create a session in the same breath, and the one it creates is
	 * `scratch`. On this Mac that session is a surface somebody uses. On a host
	 * it is nothing: Scratch is the *app's* terminal and the app runs here, so
	 * a workbench over there never asks for one — and it was still sitting in
	 * the host's `list-sessions`, in a directory chosen by this Mac, for the
	 * life of the server.
	 *
	 * It is retired only once the session that replaces it as the server's
	 * anchor has been created, and only when it is DevHub's own Scratch,
	 * marker tuple and all. A session that is not that is somebody else's and
	 * is left exactly where it is.
	 */
	private async retireRemoteAnchor(
		socket: SocketName,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<void> {
		const sessions = await this.listSessions(socket, cancel, deadline);
		const anchor = sessions.find((session) => session.name === SCRATCH_SESSION);
		if (
			anchor === undefined ||
			!sessionMatches(anchor, this.targetIdentity(SCRATCH_TARGET, []))
		) {
			return;
		}
		// Only with something else left to hold the server up. Killing the last
		// session ends the server, and with it the session just created.
		if (sessions.length < 2) return;
		await this.runTmux(
			socket,
			["kill-session", "-t", SCRATCH_SESSION],
			this.contextHome,
			cancel,
			deadline,
		);
	}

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
		const server = { configDigest: first[2] ?? "", serverPid: first[3] ?? "" };
		if (!output.success) {
			// The server was DevHub's and went away between the two commands,
			// which is the same answer an absent server gives: nothing is on it.
			if (output.noServer) return { marker, sessions: [], ...server };
			throw output.refusal();
		}
		return { marker, sessions: sessionsFrom(records.slice(1)), ...server };
	}

	/**
	 * The windows and panes of one session, in one command.
	 *
	 * Two listings share a client queue rather than a process each, and each
	 * record says which listing it came from — the two answers arrive on one
	 * stream and would otherwise be indistinguishable.
	 */
	private async listWindowsAndPanes(
		socket: SocketName,
		session: string,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<{ windows: number; panes: string[] }> {
		const output = await this.runTmux(
			socket,
			[
				"list-windows",
				"-t",
				session,
				"-F",
				`${WINDOW_RECORD}${FIELD_SEPARATOR}#{window_id}${RECORD_SEPARATOR}`,
				";",
				"list-panes",
				"-t",
				session,
				"-F",
				`${PANE_RECORD}${FIELD_SEPARATOR}${PANE_COMMAND}${RECORD_SEPARATOR}`,
			],
			this.contextHome,
			cancel,
			deadline,
		);
		if (!output.success) throw output.refusal();
		const records = parseRecords(output.stdout, 2);
		const windows = records.filter(
			(record) => record[0] === WINDOW_RECORD,
		).length;
		const panes = records
			.filter((record) => record[0] === PANE_RECORD)
			.map((record) => record[1]);
		if (windows > MAX_WINDOWS || panes.length > MAX_PANES) {
			throw shapeFailure("more windows or panes than DevHub will read");
		}
		if (windows + panes.length !== records.length) {
			throw shapeFailure("a record from a listing DevHub did not ask for");
		}
		return { windows, panes };
	}

	/** The configured shell's name on this machine, when DevHub knows it. */
	get configuredShell(): string | undefined {
		return this.shellName;
	}

	/**
	 * Whether a pane's foreground command is a shell at its prompt: the
	 * configured one, or any shell DevHub knows (`KNOWN_SHELLS`) — so a
	 * configured shell this machine does not have (`/bin/zsh` on a Linux box
	 * that runs bash) does not leave every pane unjudged. A command with no
	 * name is not known to be a shell: closing treats it as work.
	 */
	private isConfiguredShellCommand(command: string): boolean {
		const name = commandName(command);
		if (name.length === 0) return false;
		return name === this.shellName || KNOWN_SHELLS.has(name);
	}

	/**
	 * Make the running server run the config the machine has now.
	 *
	 * `-f` is read once, while a server starts, and a tmux server outlives the
	 * DevHub that started it — so "the config was in place when the server came
	 * up" is a condition DevHub cannot arrange and must therefore stop
	 * depending on. This is the server-level twin of `applySessionOptions`: the
	 * server is proven DevHub's, so what it is configured with is DevHub's to
	 * state, and re-stating it on the path every attach takes is what carries
	 * an edit — or a first config on a fresh machine — into a server that is
	 * already up.
	 *
	 * The digest is what keeps that from being a `source-file` per attach, and
	 * it is recorded in the same command as the sourcing: tmux abandons the
	 * rest of a command sequence when one command fails, so a config that does
	 * not parse leaves the old digest in place and is re-sourced — and
	 * re-reported — on the next attach, rather than being recorded as applied.
	 *
	 * A config that does not parse is a refusal and not a log line. tmux runs
	 * *none* of a file it cannot parse, so the alternative is a person whose
	 * whole config silently does nothing: the one failure that has to be
	 * visible is exactly the one `source-file -q` in the bootstrap swallows.
	 */
	private async applyUserConfig(
		socket: SocketName,
		config: UserTmuxConfig,
		// The digest the server records, as the bring-up's inventory read it.
		// Empty is a server that has never been told, which is every server a
		// DevHub without this rule created — not a digest, and never equal to
		// one.
		applied: string,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<void> {
		if (applied === config.digest) return;
		// Nothing to source when there is none — and the digest is still
		// recorded, so a config that was there and is gone is recorded as gone
		// rather than as still applied. What a removed config already set
		// cannot be unset; the server carries it until it dies, and says which
		// config it is carrying.
		if (config.path !== NO_USER_TMUX_CONFIG.path) {
			const sourced = await this.runTmux(
				socket,
				["source-file", config.path],
				this.contextHome,
				cancel,
				deadline,
			);
			// Two commands and not one sequence: tmux runs the rest of a
			// command sequence after a `source-file` that failed, so a sequence
			// would record a broken config as the one the server is running and
			// never source it again. Failing here leaves the old digest in
			// place, which is what makes the next attach try — and report — it
			// again.
			if (!sourced.success) throw configRefusal(config.path, sourced);
		}
		const recording = await this.runTmux(
			socket,
			["set-option", "-g", CONFIG_DIGEST_OPTION, config.digest],
			this.contextHome,
			cancel,
			deadline,
		);
		if (!recording.success) throw recording.refusal();
		console.log(
			config.path === NO_USER_TMUX_CONFIG.path
				? `[devhub] no tmux config at ${this.userTmuxConfigSource}, so tmux` +
						`${this.where} runs DevHub's settings only`
				: `[devhub] tmux${this.where} now runs the config at ${config.path}`,
		);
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
		config: UserTmuxConfig,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<void> {
		// The same session environment `createSession` states, from the same
		// method, because Scratch is a session DevHub made like any other.
		const scratchEnvironment = this.sessionEnvironment({
			name: SCRATCH_SESSION,
			root: this.contextHome,
			context: GLOBAL_CONTEXT,
			workspaceId: GLOBAL_ID,
			agentId: NO_AGENT,
		});
		const bootstrap = await OneShotFile.create(
			this.host,
			this.scratchDirectory,
			"devhub-tmux-bootstrap",
			bootstrapConfig(scratchEnvironment, this.owner),
		);
		let output: TmuxOutput;
		try {
			output = await this.runBootstrapProbe(
				bootstrap,
				config,
				socket,
				this.contextHome,
				scratchEnvironment,
				cancel,
				deadline,
			);
		} finally {
			await this.discard(bootstrap);
		}
		if (output.success) {
			if (output.stdout.byteLength === 0) throw portFailure("conflict");
			if (parseOptionValue(output.stdout) !== PROTOCOL_VALUE) {
				throw portFailure("conflict");
			}
			return;
		}
		// A trusted user config may already have created a session named
		// `scratch` with a foreign or partial identity. That observable
		// collision is a conflict; an actual server startup error is a failure.
		const sessions = await this.listSessions(socket, cancel, deadline).catch(
			() => [] as SessionInfo[],
		);
		if (sessions.some((session) => session.name === SCRATCH_SESSION)) {
			throw portFailure("conflict");
		}
		throw output.refusal();
	}

	private async runBootstrapProbe(
		bootstrap: OneShotFile,
		config: UserTmuxConfig,
		socket: SocketName,
		root: string,
		sessionEnvironment: Readonly<Record<string, string>>,
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<TmuxOutput> {
		// `show-options` alone does not create a server. Start it and read the
		// marker in one client queue: on an existing server `start-server` is
		// a no-op and the startup config is ignored, so this stays
		// observational; on a new server the config has created the fully
		// marked Scratch session before the read.
		const command = [
			"start-server",
			";",
			"show-options",
			"-gqv",
			PROTOCOL_OPTION,
		];
		return this.runTmuxSpec(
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
				env: {
					...this.tmuxEnvironment(),
					// A new server's global environment is the environment of the
					// client that started it, so the theme is in the very first
					// pane — Scratch's, made by the config below — as well.
					...this.themeEnvironment(),
					[BOOTSTRAP_ENV_ROOT]: root,
					[BOOTSTRAP_ENV_USER_CONFIG]: config.path,
					...bootstrapEnvironment(sessionEnvironment),
				},
			},
			command,
			cancel,
			deadline,
		);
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
