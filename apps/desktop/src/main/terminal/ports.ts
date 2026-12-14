/**
 * The terminal runtime's port vocabulary.
 *
 * Ported from the Rust `devhub_app_core::ports` and `state` types the tmux
 * adapter spoke: the domain values it accepts and the inspection values it
 * returns. Everything tmux — socket names, session names, marker options,
 * process output — stops inside the runtime; nothing here names any of it
 * except the socket, which is a configured value the settings window shows,
 * and a diagnostic, which may quote what tmux itself said (see `PortFailure`).
 *
 * These types live beside the runtime rather than in the app model because the
 * model must not be able to describe a tmux resource. The model passes targets
 * in and reads inspections out.
 */

import type { AppErrorCodeWire } from "../../ipc/appShell.js";
import type { ResourceInspection } from "../../model/domain.js";
import { errorWireAt, NamedFailure, withDetail } from "../../model/wire.js";
import type { RuntimeId } from "../runtime/runtime.js";
import type { SecretLocation } from "../secrets/secretStore.js";

/** Why a runtime operation could not complete. */
export type PortErrorCode =
	| "unavailable"
	| "conflict"
	| "cancelled"
	| "timed_out"
	| "incompatible"
	// A workspace whose directory has been renamed or deleted. Its own
	// condition, because the runtime is not the thing that is wrong: saying
	// "the runtime is unavailable" for a removed worktree sends a reader to
	// look at tmux, which is working perfectly.
	| "root_missing"
	| "root_inaccessible"
	// A tmux client that never reached a server, because the socket it would
	// connect through cannot be used. Never a conflict: there is no server on
	// the other end to be somebody else's. Its own two conditions, because
	// what to do next differs — a path too long for a socket address is fixed
	// by a shorter `TMUX_TMPDIR`, anything else about the socket by looking at
	// the directory tmux names. See `serverReach` in `command.ts`.
	| "socket_path_too_long"
	| "socket_unusable"
	| "failed";

/** What each kind of runtime failure is drawn as, outside an Agent's pane. */
const PORT_FAILURE_SHOWN_AS: Readonly<Record<PortErrorCode, AppErrorCodeWire>> =
	{
		unavailable: "machine_unavailable",
		incompatible: "machine_unavailable",
		timed_out: "machine_timed_out",
		cancelled: "operation_cancelled",
		conflict: "machine_command_failed",
		failed: "machine_command_failed",
		root_missing: "workspace_unavailable",
		root_inaccessible: "workspace_unavailable",
		socket_path_too_long: "terminal_socket_path_too_long",
		socket_unusable: "terminal_socket_unusable",
	};

/**
 * A runtime failure: a code, and one optional `detail` sentence.
 *
 * # What the isolation between DevHub and a foreign tmux actually protects
 *
 * The rule that matters runs one way: **a session DevHub owns must not be
 * casually attachable from a bare `tmux`.** That is what the dedicated socket
 * name and the marker protocol are for, and nothing here may weaken either of
 * them — DevHub still refuses a socket it cannot prove is its own, and it
 * still never names an unmarked session.
 *
 * The other direction was a rule this comment used to state and no threat
 * required: that a diagnostic must never contain a word tmux said, in case
 * some other server's session names appeared in it. They may. A person reading
 * a DevHub diagnostic is the person running both tmuxes, and the price of the
 * silence was paid every time something went wrong: `tmux kill-session`
 * refusing with a sentence that says exactly what to do next reached the pane
 * as "the Agent runtime refused the request", which names no command, no
 * reason and nothing to try.
 *
 * So `detail` is one short sentence naming what DevHub asked for and what it
 * was told — composed at the one place that runs tmux (`runTmux`, in
 * `tmux.ts`), so what a refusal says is decided once rather than at forty
 * throw sites. It is bounded: one line, not a transcript, because a diagnostic
 * is something a person reads on a pane and not a log. A failure raised for
 * the *shape* of an answer rather than for a refusal carries its own sentence
 * instead, saying which shape rule the answer broke — no provider output is
 * involved in one of those, and there is nothing of tmux's to quote.
 *
 * # How it is drawn
 *
 * A `NamedFailure`: where it reaches the one conversion outside an Agent's
 * pane — opening a dev container, a folder on a host — it is drawn as the
 * machine's failure its code says (`PORT_FAILURE_SHOWN_AS`), with its
 * sentence as the detail. An Agent's pane names it in the Agent's own words
 * instead (`portRefusal`), before it gets that far.
 */
export class PortFailure extends NamedFailure {
	readonly code: PortErrorCode;
	readonly detail: string | undefined;
	/** See `PortFailureOptions.settled`. */
	readonly settled: Promise<void> | undefined;

	constructor(code: PortErrorCode, options?: PortFailureOptions) {
		super(
			withDetail(
				errorWireAt(PORT_FAILURE_SHOWN_AS[code]),
				options?.detail ?? `terminal runtime ${code.replaceAll("_", " ")}`,
			),
			{ cause: options?.cause },
		);
		this.name = "PortFailure";
		this.code = code;
		this.detail = options?.detail;
		this.settled = options?.settled?.then(
			() => undefined,
			() => undefined,
		);
	}
}

export interface PortFailureOptions extends ErrorOptions {
	/** One short sentence: what was asked for, and what it was told. */
	readonly detail?: string;
	/**
	 * A refusal that holds only until this settles, however it settles: a
	 * terminal refused while its host is opened. The one refused is asked
	 * again then (`terminal/service.ts`), whether the opening connected, met
	 * a master already up, or failed — each of which it says for itself.
	 */
	readonly settled?: Promise<unknown>;
}

/** The `settled` of a refusal, wherever it is in `failure`'s causes. */
export function refusalSettled(failure: unknown): Promise<void> | undefined {
	for (let at: unknown = failure, depth = 0; depth < 8; depth += 1) {
		if (at instanceof PortFailure && at.settled !== undefined) {
			return at.settled;
		}
		if (!(at instanceof Error)) return undefined;
		at = at.cause;
	}
	return undefined;
}

export function portFailure(
	code: PortErrorCode,
	options?: PortFailureOptions,
): PortFailure {
	return new PortFailure(code, options);
}

/**
 * Cooperative cancellation for one operation.
 *
 * A child token is cancelled by its parent but not the reverse, which is how a
 * superseded attach cancels only its own provider work.
 */
export class CancellationToken {
	private cancelled = false;
	private readonly children = new Set<CancellationToken>();
	private readonly listeners = new Set<() => void>();

	get isCancelled(): boolean {
		return this.cancelled;
	}

	cancel(): void {
		if (this.cancelled) return;
		this.cancelled = true;
		for (const child of this.children) child.cancel();
		this.children.clear();
		for (const listener of this.listeners) listener();
		this.listeners.clear();
	}

	/**
	 * Run this when the operation is abandoned, or now if it already has been.
	 *
	 * `check` serves the code that is between two awaits and can look; this
	 * serves the code that is *inside* one and cannot — a directory walk part
	 * way through, a child process with nobody left to read its output. Without
	 * it a token can only be noticed at the seams, and the work that takes the
	 * longest is exactly the work with no seam in it.
	 *
	 * Running immediately when the token is already cancelled is the whole point
	 * rather than a convenience: a caller that registered a moment too late
	 * would otherwise wait forever for an event that has been and gone.
	 */
	onCancelled(listener: () => void): void {
		if (this.cancelled) {
			listener();
			return;
		}
		this.listeners.add(listener);
	}

	child(): CancellationToken {
		const child = new CancellationToken();
		if (this.cancelled) child.cancel();
		else this.children.add(child);
		return child;
	}

	/** Throws if this operation has been abandoned. */
	check(): void {
		if (this.cancelled) throw portFailure("cancelled");
	}
}

const MAX_SOCKET_NAME_BYTES = 64;

/**
 * A tmux socket name (`tmux -L <name>`).
 *
 * The value comes from the config file, so it is validated before it can ever
 * reach argv: a name with a separator or a space would be a different socket,
 * or a different argument entirely.
 */
export type SocketName = string & { readonly __brand: "SocketName" };

export function isValidSocketName(value: string): boolean {
	return (
		value.length > 0 &&
		value.length <= MAX_SOCKET_NAME_BYTES &&
		/^[A-Za-z0-9_.-]+$/u.test(value)
	);
}

export function socketName(value: string): SocketName {
	if (!isValidSocketName(value)) throw portFailure("failed");
	return value as SocketName;
}

/** The extra tmux arguments the config may set. Only these two are safe. */
export function isSafeTmuxArgument(argument: string): boolean {
	return argument === "-u" || argument === "-2";
}

/**
 * Where a terminal is, as a value.
 *
 * A path is a path on one computer: `/srv/app` on two hosts is two folders and
 * two tmux servers, and a target that carried only the path would be answered
 * by whichever server was asked. So every target names its machine, and every
 * consumer takes its tmux adapter from that name rather than from whichever
 * one it happens to hold.
 */
export interface TerminalMachine {
	readonly machine: RuntimeId;
}

/** A workspace's terminal: the folder it lives in, named by its workspace id. */
export interface WorkspaceTerminalTarget extends TerminalMachine {
	readonly workspaceId: string;
	/** Absolute, canonical. */
	readonly root: string;
}

/**
 * An Agent's session: one workspace's folder, named by the Agent's own id.
 *
 * An Agent is a tmux session like any other, and that is the entire point of
 * retiring the separate Agent runtime: the same socket, the same markers, the
 * same client. What makes it a different *kind* of target is not its transport
 * but its lifetime — a workspace terminal is a place that is created on
 * demand and outlives whatever runs in it, while an Agent session runs one
 * command and ends when that command ends.
 */
export interface AgentTerminalTarget extends TerminalMachine {
	readonly agentId: string;
	readonly workspaceId: string;
	/** Absolute, canonical: the workspace root the Agent runs in. */
	readonly root: string;
}

/**
 * An Agent's own terminal (`Cmd+Q V`, `devhub --tell pane show terminal`), named by
 * its own id — the Agent's id for every one DevHub opens now — and marked
 * with its Agent's Workspace.
 *
 * An Agent's lifetime with a person's shell in it: a session of its own on the
 * Workspace's machine, created once with whatever it runs — the login shell,
 * or the command it was opened with — and gone when that ends, which is what
 * closes its pane. Unlike the Workspace's own session it is never recreated
 * on demand; a terminal that ended is not a place to go back to.
 */
export interface PaneTerminalTarget extends TerminalMachine {
	readonly terminalId: string;
	readonly workspaceId: string;
	/** Absolute, canonical: the root of the Workspace it belongs to. */
	readonly root: string;
}

/**
 * Which terminal a request is about.
 *
 * `scratch` is the tmux server's anchor: the session the bootstrap creates in
 * the same breath as the server, so the server has DevHub's marker from its
 * first instant (see `bootstrapConfig` in `tmux.ts`). It has no workspace and
 * its root is the launch home. It is not Scratch any more — Scratch is a
 * Workspace, today's daily folder, and its terminal is that Workspace's
 * session — so nothing accounts for it and the startup sweep reaps it
 * (`sessionSweep.ts`); the name is the one it had when it was.
 */
export type TerminalTarget =
	| ({ readonly kind: "scratch" } & TerminalMachine)
	| ({ readonly kind: "workspace" } & WorkspaceTerminalTarget)
	| ({ readonly kind: "agent" } & AgentTerminalTarget)
	| ({ readonly kind: "terminal" } & PaneTerminalTarget)
	| ({ readonly kind: "resident" } & ResidentTerminalTarget);

/** A pane of a Workspace's layout (`model/layoutTree.ts`): its PTY, by its id. */
export interface ResidentTerminalTarget extends TerminalMachine {
	readonly workspaceId: string;
	readonly residentId: string;
	/** Absolute, canonical: the root of the Workspace it belongs to. */
	readonly root: string;
}

export function residentTarget(
	machine: RuntimeId,
	workspaceId: string,
	residentId: string,
	root: string,
): TerminalTarget {
	return { kind: "resident", machine, workspaceId, residentId, root };
}

/** The anchor session, on one machine. */
export function scratchTarget(machine: RuntimeId): TerminalTarget {
	return { kind: "scratch", machine };
}

/** This machine's Scratch, for the callers that are about this machine. */
export const SCRATCH_TARGET: TerminalTarget = scratchTarget("local");

export function workspaceTarget(
	machine: RuntimeId,
	workspaceId: string,
	root: string,
): TerminalTarget {
	return { kind: "workspace", machine, workspaceId, root };
}

export function agentTarget(
	machine: RuntimeId,
	agentId: string,
	workspaceId: string,
	root: string,
): TerminalTarget {
	return { kind: "agent", machine, agentId, workspaceId, root };
}

export function paneTerminalTarget(
	machine: RuntimeId,
	terminalId: string,
	workspaceId: string,
	root: string,
): TerminalTarget {
	return { kind: "terminal", machine, terminalId, workspaceId, root };
}

export function sameTarget(
	left: TerminalTarget,
	right: TerminalTarget,
): boolean {
	if (left.kind !== right.kind) return false;
	if (left.machine !== right.machine) return false;
	if (left.kind === "scratch") return true;
	if (left.kind === "agent") {
		// The Agent id is the whole identity: a workspace can be reopened at a
		// different root, and the Agent running in it is still that Agent.
		return right.kind === "agent" && left.agentId === right.agentId;
	}
	if (left.kind === "terminal") {
		return right.kind === "terminal" && left.terminalId === right.terminalId;
	}
	if (left.kind === "resident") {
		return (
			right.kind === "resident" &&
			left.workspaceId === right.workspaceId &&
			left.residentId === right.residentId
		);
	}
	return (
		right.kind === "workspace" &&
		left.workspaceId === right.workspaceId &&
		left.root === right.root
	);
}

/**
 * What an Agent session is started with.
 *
 * The command is not resolved to an absolute path here. tmux execs it from the
 * server's own environment, which is DevHub's frozen launch environment — the
 * same PATH the workspace terminals get — so a command DevHub can find is a
 * command the Agent can run, and there is no second resolution to disagree
 * with the first.
 */
export interface AgentSessionCommand {
	readonly file: string;
	readonly args: readonly string[];
	/** Extra variables for this Agent only, on top of the server's. */
	readonly env: Readonly<Record<string, string>>;
	/**
	 * Variables whose values are in DevHub's secret store, by where each is
	 * (`[[agent_profiles]] secrets`). The launch script reads each one just
	 * before it starts the program (`TmuxTerminalRuntime`), so a value is in
	 * no argv and no file DevHub writes. Only on this machine, whose store it
	 * is: a launch elsewhere with any is refused.
	 */
	readonly secrets?: Readonly<Record<string, SecretLocation>>;
}

/**
 * A session DevHub owns, as it is written to disk.
 *
 * This is the only durable record of a tmux resource: an unmarked session is
 * counted and never named, so it can never become a kill target after a crash.
 */
export type OwnedSessionRecord =
	| { readonly kind: "scratch"; readonly sessionName: string }
	| {
			readonly kind: "workspace";
			readonly workspaceId: string;
			readonly sessionName: string;
	  }
	| {
			readonly kind: "agent";
			readonly agentId: string;
			readonly workspaceId: string;
			readonly sessionName: string;
	  }
	| {
			readonly kind: "terminal";
			readonly terminalId: string;
			readonly workspaceId: string;
			readonly sessionName: string;
	  }
	/**
	 * The session every PTY behind the PTY server is a window of
	 * (`pty/ptyServer.ts`): the server's, as Scratch is, never closed by a
	 * sweep; its windows are what is accounted for.
	 */
	| { readonly kind: "pty-session"; readonly sessionName: string }
	/** One PTY: a window of that session, named by DevHub's id for it. */
	| {
			readonly kind: "pty";
			readonly ptyId: string;
			readonly ptyKind: "agent" | "agent-host";
			readonly workspaceId: string;
			readonly sessionName: string;
	  };

/** A marked session as a listing finds it, with the DevHub that made it. */
export interface MarkedSession {
	readonly record: OwnedSessionRecord;
	/** The owner id it carries; undefined for a session from before owners. */
	readonly owner: string | undefined;
}

export function ownedSessionName(record: OwnedSessionRecord): string {
	return record.sessionName;
}

export function sameOwnedSession(
	left: OwnedSessionRecord,
	right: OwnedSessionRecord,
): boolean {
	if (left.kind !== right.kind || left.sessionName !== right.sessionName) {
		return false;
	}
	if (left.kind === "scratch") return true;
	if (left.kind === "agent") {
		return (
			right.kind === "agent" &&
			left.agentId === right.agentId &&
			left.workspaceId === right.workspaceId
		);
	}
	if (left.kind === "terminal") {
		return (
			right.kind === "terminal" &&
			left.terminalId === right.terminalId &&
			left.workspaceId === right.workspaceId
		);
	}
	if (left.kind === "pty-session") return right.kind === "pty-session";
	if (left.kind === "pty") {
		return (
			right.kind === "pty" &&
			left.ptyId === right.ptyId &&
			left.workspaceId === right.workspaceId
		);
	}
	return right.kind === "workspace" && left.workspaceId === right.workspaceId;
}

/**
 * The sessions that must exist for the app's persisted workspaces.
 *
 * Session names are deterministic domain values, so this set can be rebuilt
 * from the snapshot alone after a crash.
 */
export interface RequiredTerminalSet {
	readonly sessions: readonly OwnedSessionRecord[];
}

export function requiredTerminalSet(
	sessions: readonly OwnedSessionRecord[],
): RequiredTerminalSet {
	const names = new Set<string>();
	for (const session of sessions) {
		if (names.has(session.sessionName)) throw portFailure("failed");
		names.add(session.sessionName);
	}
	if (!sessions.some((session) => session.kind === "scratch")) {
		throw portFailure("failed");
	}
	return { sessions: [...sessions] };
}

/** What a socket looks like before the app is allowed to adopt it. */
export type SocketTargetPreflightState =
	| "not_checked"
	| "target_absent"
	| "target_devhub_empty"
	| "wrong_marker"
	| "marked_sessions";

export interface TerminalPreflight {
	readonly requestedSocketName: SocketName;
	readonly state: SocketTargetPreflightState;
	readonly ownedSessionCount: number;
	readonly unknownSessionCount: number;
}

export function terminalPreflight(
	requestedSocketName: SocketName,
	state: SocketTargetPreflightState,
	ownedSessionCount: number,
	unknownSessionCount: number,
): TerminalPreflight {
	if (
		(state === "target_absent" &&
			(ownedSessionCount !== 0 || unknownSessionCount !== 0)) ||
		(state === "target_devhub_empty" && ownedSessionCount !== 0)
	) {
		throw portFailure("failed");
	}
	return {
		requestedSocketName,
		state,
		ownedSessionCount,
		unknownSessionCount,
	};
}

export interface TerminalOwnedSessions {
	readonly sessions: readonly OwnedSessionRecord[];
	readonly unknownSessionCount: number;
}

export function terminalOwnedSessions(
	sessions: readonly OwnedSessionRecord[],
	unknownSessionCount: number,
): TerminalOwnedSessions {
	const names = new Set<string>();
	for (const session of sessions) {
		if (names.has(session.sessionName)) throw portFailure("failed");
		names.add(session.sessionName);
	}
	return { sessions, unknownSessionCount };
}

/** What closing a workspace would destroy, per resource kind. */
export interface TerminalInspection {
	readonly process: ResourceInspection;
	readonly extraPanes: ResourceInspection;
	readonly extraWindows: ResourceInspection;
}

/**
 * The environment and home every DevHub child is launched with.
 *
 * Frozen at startup: the terminal must not observe an environment that changed
 * under it, and the same values are what the shell inside tmux inherits.
 */
export interface RuntimeLaunchContext {
	/** Absolute. The client's working directory and the Scratch session's root. */
	readonly home: string;
	readonly environment: Readonly<Record<string, string | undefined>>;
}
